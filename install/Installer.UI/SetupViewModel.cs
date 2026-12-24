using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.Linq;
using System.Net.Http;
using System.Runtime.CompilerServices;
using System.Windows.Input;

namespace Installer.UI;

public enum SetupPage { Welcome, Connect, Maintenance, Progress, Done, Error }

public enum SetupAction { Install, Repair, Remove }

public enum TaskState { Waiting, Running, Done }

public abstract class Observable : INotifyPropertyChanged
{
    public event PropertyChangedEventHandler? PropertyChanged;

    protected void Set<T>(ref T field, T value, [CallerMemberName] string name = "")
    {
        if (EqualityComparer<T>.Default.Equals(field, value)) return;
        field = value;
        Raise(name);
    }

    protected void Raise(params string[] names)
    {
        foreach (var name in names) PropertyChanged?.Invoke(this, new PropertyChangedEventArgs(name));
    }
}

public sealed class Command : ICommand
{
    private readonly Action<object?> _execute;
    private readonly Func<bool> _canExecute;

    public Command(Action<object?> execute, Func<bool>? canExecute = null)
    {
        _execute = execute;
        _canExecute = canExecute ?? (() => true);
    }

    public event EventHandler? CanExecuteChanged
    {
        add => CommandManager.RequerySuggested += value;
        remove => CommandManager.RequerySuggested -= value;
    }

    public bool CanExecute(object? parameter) => _canExecute();
    public void Execute(object? parameter) => _execute(parameter);
}

/// <summary>Строка страницы хода: шаг и действия MSI, с которых он начинается.</summary>
public sealed class TaskItem : Observable
{
    private TaskState _state;

    public TaskItem(string text, params string[] actions)
    {
        Text = text;
        Actions = actions;
    }

    public string Text { get; }
    public string[] Actions { get; }

    public TaskState State
    {
        get => _state;
        set => Set(ref _state, value);
    }
}

/// <summary>Состояние и команды окна установщика; живёт в потоке окна.</summary>
public sealed class SetupViewModel : Observable
{
    /// <summary>Имена действий, которые даёт им установщик (install/Installer.cs, RevitServerInstaller.cs).</summary>
    public const string StopAction = "ToadStopAgent", RegisterAction = "ToadRegister", CleanupAction = "ToadCleanup";

    private readonly HttpClient _http;
    private SetupPage _page;
    private SetupAction _action = SetupAction.Install;
    private double _progress;
    private string _status = "Подготовка";
    private string _errorText = "";
    private string _server;
    private string _code;
    private string _connectError = "";
    private bool _checking;
    private bool _rebootNeeded;
    private bool _succeeded;
    private bool _cancelled;

    public SetupViewModel(SetupInfo info, string logFile, HttpMessageHandler? handler = null)
    {
        Info = info;
        LogFile = logFile;
        _server = info.Server;
        _code = info.Code;
        _http = new HttpClient(handler ?? new HttpClientHandler()) { Timeout = TimeSpan.FromSeconds(10) };
        StopWarning = info.Mode == SetupMode.Install ? "" : info.Product.StopWarning;
        _page = info.Mode switch
        {
            SetupMode.Maintenance => SetupPage.Maintenance,
            SetupMode.Remove => SetupPage.Progress,
            _ => SetupPage.Welcome
        };

        InstallCommand = new Command(_ =>
        {
            if (NeedsConnect) Page = SetupPage.Connect;
            else Start(SetupAction.Install);
        });
        ConnectCommand = new Command(_ => Connect(), () => !Checking && Server.Trim().Length > 0 && Code.Trim().Length > 0);
        SkipCommand = new Command(_ =>
        {
            ConnectTo = null;
            Start(SetupAction.Install);
        }, () => !Checking);
        BackCommand = new Command(_ => Page = CanSkip ? SetupPage.Welcome : SetupPage.Maintenance, () => !Checking);
        ShowConnectCommand = new Command(_ => Page = SetupPage.Connect);
        RepairCommand = new Command(_ => Start(SetupAction.Repair));
        RemoveCommand = new Command(_ => Start(SetupAction.Remove));
        CancelCommand = new Command(_ => Cancel());
        CloseCommand = new Command(_ => CloseRequested?.Invoke(this, EventArgs.Empty));
        RetryCommand = new Command(_ => Retry());
        OpenCommand = new Command(p => Open(p as string));
    }

    /// <summary>Выбор сделан, MSI может начинать.</summary>
    public event EventHandler<SetupAction>? Started;

    public event EventHandler? CloseRequested;

    public SetupInfo Info { get; }
    public string LogFile { get; }
    public ObservableCollection<TaskItem> Tasks { get; } = new();

    public ICommand InstallCommand { get; }
    public ICommand ConnectCommand { get; }
    public ICommand SkipCommand { get; }
    public ICommand BackCommand { get; }
    public ICommand ShowConnectCommand { get; }
    public ICommand RepairCommand { get; }
    public ICommand RemoveCommand { get; }
    public ICommand CancelCommand { get; }
    public ICommand CloseCommand { get; }
    public ICommand RetryCommand { get; }
    public ICommand OpenCommand { get; }

    public SetupPage Page
    {
        get => _page;
        private set
        {
            Set(ref _page, value);
            Raise(nameof(CanClose));
        }
    }

    public bool CanClose => Page != SetupPage.Progress;

    // ---------- первые страницы ----------

    public string Title => Info.Mode switch
    {
        SetupMode.Upgrade => "Обновление " + Info.Product.Name,
        SetupMode.Maintenance => Info.Product.Name + " " + Info.Version,
        SetupMode.Remove => "Удаление " + Info.Product.Name,
        _ => "Установка " + Info.Product.Name
    };

    public bool IsUpgrade => Info.Mode == SetupMode.Upgrade;
    public bool HasHighlights => Info.Highlights.Count > 0 && !ShowNothingFound;

    /// <summary>Подключённого агента обновление не трогает, а новому нужны адрес и код.</summary>
    public bool NeedsConnect => !Info.Connected;

    public string InstallText => NeedsConnect ? "Далее" : IsUpgrade ? "Обновить" : "Установить";
    public string FoundTitle => Info.Product.FoundTitle(Info.Years);
    public string FoundHint => Info.Product.FoundHint(Info.Years);
    public bool ShowNothingFound => Info.Years.Count == 0 && Info.Product.WarnWhenNothingFound;
    public string StopWarning { get; }
    public bool HasStopWarning => StopWarning.Length > 0;

    // ---------- подключение ----------

    public string Server
    {
        get => _server;
        set
        {
            Set(ref _server, value);
            ConnectError = "";
        }
    }

    public string Code
    {
        get => _code;
        set
        {
            Set(ref _code, value);
            ConnectError = "";
        }
    }

    public string ConnectError
    {
        get => _connectError;
        private set
        {
            Set(ref _connectError, value);
            Raise(nameof(HasConnectError), nameof(ShowSkipHint));
        }
    }

    public bool HasConnectError => ConnectError.Length > 0;

    public bool Checking
    {
        get => _checking;
        private set
        {
            Set(ref _checking, value);
            Raise(nameof(ConnectText));
            CommandManager.InvalidateRequerySuggested();
        }
    }

    /// <summary>Уже установленного агента сюда привело желание подключить: пропускать нечего.</summary>
    public bool CanSkip => Info.Mode != SetupMode.Maintenance;

    public bool ShowSkipHint => CanSkip && !HasConnectError;
    public string ConnectText => Checking ? "Проверяем…" : !CanSkip ? "Подключить" : IsUpgrade ? "Обновить" : "Установить";

    /// <summary>Проверенные адрес и код; null — подключение пропущено или уже есть.</summary>
    public (string Server, string Code)? ConnectTo { get; private set; }

    private async void Connect()
    {
        var server = ConnectCheck.Server(Server);
        var code = ConnectCheck.NormalizeCode(Code);
        if (server == null || code == null)
        {
            ConnectError = server == null ? "Адрес не разобрать. Он такой же, как в браузере, например http://toadflow:8080" : "Код не разобрать. Он вида " + Info.Product.CodePlaceholder + ".";
            return;
        }

        Checking = true;
        string? error;
        try
        {
            error = await ConnectCheck.AskAsync(_http, server, Info.Product.CheckPath, code);
        }
        finally
        {
            Checking = false;
        }

        if (error != null)
        {
            ConnectError = error;
            return;
        }

        ConnectTo = (server, code);
        // Починка ставит те же файлы и по дороге подключает — отдельного действия у MSI для этого нет.
        Start(CanSkip ? SetupAction.Install : SetupAction.Repair);
    }

    // ---------- ход ----------

    public double Progress
    {
        get => _progress;
        private set
        {
            Set(ref _progress, value);
            Raise(nameof(Percent));
        }
    }

    public string Percent => (int)Math.Round(Progress * 100) + " %";

    public string Status
    {
        get => _status;
        private set => Set(ref _status, value);
    }

    public bool CancelRequested { get; private set; }

    public string ProgressTitle => _action switch
    {
        SetupAction.Remove => "Удаляем " + Info.Product.Name,
        SetupAction.Repair => (ConnectTo != null ? "Подключаем " : "Восстанавливаем ") + Info.Product.Name,
        _ => (IsUpgrade ? "Обновляем до " : "Устанавливаем ") + Info.Version
    };

    /// <summary>Отпустить MSI с выбранным действием.</summary>
    public void Start(SetupAction action)
    {
        _action = action;
        Tasks.Clear();
        if (HasStopWarning) Tasks.Add(new TaskItem("Закрытие работающего агента", StopAction));
        if (action == SetupAction.Remove)
        {
            Tasks.Add(new TaskItem("Удаление файлов", "StopServices", CleanupAction, "RemoveFiles"));
            Tasks.Add(new TaskItem("Удаление из списка приложений", "UnpublishFeatures", "UnpublishProduct"));
        }
        else
        {
            Tasks.Add(new TaskItem("Копирование файлов", "InstallFiles"));
            if (ConnectTo != null) Tasks.Add(new TaskItem("Подключение к " + ConnectTo.Value.Server, RegisterAction));
            Tasks.Add(new TaskItem("Запись в список приложений", "RegisterProduct", "PublishFeatures", "PublishProduct"));
            if (IsUpgrade) Tasks.Add(new TaskItem("Удаление версии " + Info.PreviousVersion, "RemoveExistingProducts"));
        }

        Raise(nameof(ProgressTitle), nameof(DoneTitle), nameof(DoneText));
        Page = SetupPage.Progress;
        Started?.Invoke(this, action);
    }

    public void OnProgress(int[] fields, ProgressCounter counter)
    {
        counter.OnProgress(fields);
        Progress = counter.Progress;
    }

    public void OnActionData(ProgressCounter counter)
    {
        counter.OnActionData();
        Progress = counter.Progress;
    }

    public void OnActionStart(string action, bool executing)
    {
        // До выполнения идёт только закрытие агента: остальное в составлении сценария — ещё не работа.
        if (!executing && action != StopAction) return;
        var index = Tasks.ToList().FindIndex(t => t.Actions.Contains(action));
        if (index < 0 || Tasks[index].State != TaskState.Waiting) return;
        foreach (var done in Tasks.Take(index)) done.State = TaskState.Done;
        Tasks[index].State = TaskState.Running;
        if (!CancelRequested) Status = Tasks[index].Text;
    }

    private void Cancel()
    {
        if (Page != SetupPage.Progress)
        {
            CloseRequested?.Invoke(this, EventArgs.Empty);
            return;
        }

        CancelRequested = true;
        Status = "Отменяем…";
    }

    // ---------- итог ----------

    public string DoneTitle => _action switch
    {
        SetupAction.Remove => "Удалено",
        SetupAction.Repair => ConnectTo != null ? "Готово" : "Восстановлено",
        _ => IsUpgrade ? "Обновлено до " + Info.Version : "Готово"
    };

    public string DoneText
    {
        get
        {
            if (_action == SetupAction.Remove) return Info.Product.RemovedText;
            var connected = Info.Product.IsConnected();
            var text = Info.Product.DoneText(connected);
            if (!connected && ConnectTo != null) text = "Файлы установлены, но сервер ToadFlow не принял подключение. " + text;
            return _rebootNeeded ? text + " Часть файлов была занята — они заменятся после перезагрузки." : text;
        }
    }

    public bool ShowLinks => _action != SetupAction.Remove;

    public string ErrorTitle => (_action == SetupAction.Remove ? "Удаление " : "Установка ") +
                                (_action == SetupAction.Remove ? _cancelled ? "прервано" : "не завершено" : _cancelled ? "прервана" : "не завершена");

    public string ErrorHint => Info.Mode switch
    {
        SetupMode.Upgrade => "Изменения отменены: на машине осталась версия " + Info.PreviousVersion + ".",
        SetupMode.Install => "Изменения отменены: ничего не установлено.",
        _ => "Изменения отменены: версия " + Info.Version + " осталась как была."
    };

    public string ErrorText
    {
        get => _errorText;
        private set
        {
            Set(ref _errorText, value);
            Raise(nameof(HasErrorText));
        }
    }

    public bool HasErrorText => ErrorText.Length > 0;
    public bool HasLog => !string.IsNullOrEmpty(LogFile) && System.IO.File.Exists(LogFile);

    public void OnError(string text)
    {
        if (ErrorText.Length == 0) ErrorText = text;
    }

    public void OnFilesInUse() => _rebootNeeded = true;

    public void OnEnd(int result)
    {
        _succeeded = result == 1;
        _cancelled = result == 2;
    }

    /// <summary>MSI закончил.</summary>
    public void Finish()
    {
        if (_succeeded)
        {
            foreach (var task in Tasks) task.State = TaskState.Done;
            Progress = 1;
            Raise(nameof(DoneTitle), nameof(DoneText), nameof(ShowLinks));
            Page = SetupPage.Done;
            return;
        }

        _cancelled |= CancelRequested;
        Raise(nameof(ErrorTitle), nameof(ErrorHint), nameof(HasLog));
        Page = SetupPage.Error;
    }

    private void Retry()
    {
        if (Info.Package.Length > 0) Launch(new ProcessStartInfo("msiexec.exe", "/i \"" + Info.Package + "\"") { UseShellExecute = false });
        CloseRequested?.Invoke(this, EventArgs.Empty);
    }

    private void Open(string? target)
    {
        var url = target switch { "release" => Info.ReleaseUrl, "help" => Info.Product.HelpUrl, "log" => LogFile, _ => "" };
        if (url.Length > 0) Launch(new ProcessStartInfo(url) { UseShellExecute = true });
    }

    private static void Launch(ProcessStartInfo start)
    {
        try
        {
            Process.Start(start)?.Dispose();
        }
        catch (Win32Exception exception)
        {
            Trace.Write(start.FileName + ": " + exception.Message); // нет браузера или файла — показать нечего
        }
    }
}
