using System;
using System.Linq;
using System.Net;
using System.Threading;
using System.Windows.Threading;
using Installer.UI.Views;
using ToadDesign;
using WixToolset.Dtf.WindowsInstaller;

namespace Installer.UI;

/// <summary>
///     Окно установщика внутри msiexec: <see cref="Initialize" /> — до установки, <see cref="ProcessMessage" /> — на каждое сообщение,
///     <see cref="Shutdown" /> — в конце. Окно живёт в своём потоке; поток MSI ждёт выбора, дальше только передаёт ему сообщения.
/// </summary>
public sealed class EmbeddedWindow : IEmbeddedUI
{
    private readonly ManualResetEvent _started = new(false);
    private readonly ManualResetEvent _closed = new(false);
    private readonly ProgressCounter _counter = new();
    private Thread? _thread;
    private SetupViewModel? _model;
    private Dispatcher? _dispatcher;
    private SetupAction? _choice;

    public bool Initialize(Session session, string resourcePath, ref InstallUIOptions internalUILevel)
    {
        // Тихая и сокращённая установка остаются обычными: показывать и спрашивать нечего.
        if ((internalUILevel & InstallUIOptions.Full) != InstallUIOptions.Full) return false;

        SetupInfo info;
        string log;
        try
        {
            info = SetupInfo.Read(session);
            log = session["MsiLogFileLocation"];
        }
        catch (Exception exception)
        {
            Trace.Write("Сессия не прочиталась, дальше — обычные окна Windows: " + exception);
            return false;
        }

        Trace.Write($"{info.Product.Name}: {info.Mode} {info.Version}, прежняя «{info.PreviousVersion}», найдено {string.Join(", ", info.Years)}, подключён {info.Connected}");
        _thread = new Thread(() => Run(info, log)) { Name = "ToadFlow installer window" };
        _thread.SetApartmentState(ApartmentState.STA);
        _thread.Start();

        if (WaitHandle.WaitAny(new WaitHandle[] { _started, _closed }) == 1)
        {
            // Окно не открылось вовсе — установку это срывать не должно; закрыл человек — отмена.
            if (_model == null) return false;
            throw new InstallCanceledException();
        }

        Trace.Write("Выбор: " + _choice);
        Apply(session);
        // UacOnly: без него тихий режим не спрашивает права администратора, а установка на всю машину без них падает.
        internalUILevel = InstallUIOptions.Silent | InstallUIOptions.SourceResolutionOnly | InstallUIOptions.UacOnly;
        return true;
    }

    public MessageResult ProcessMessage(InstallMessage messageType, Record messageRecord, MessageButtons buttons, MessageIcon icon, MessageDefaultButton defaultButton)
    {
        var model = _model;
        var dispatcher = _dispatcher;
        if (model == null || dispatcher == null) return MessageResult.None;

        // Запись действительна только в этом вызове: окну отдаются готовые значения.
        switch (messageType)
        {
            case InstallMessage.Progress:
                var fields = Enumerable.Range(1, 4).Select(i => Integer(messageRecord, i)).ToArray();
                Post(() => model.OnProgress(fields, _counter));
                break;
            case InstallMessage.ActionStart:
                var action = Text(messageRecord, 1);
                Post(() => model.OnActionStart(action, _counter.Executing));
                break;
            case InstallMessage.ActionData:
                Post(() => model.OnActionData(_counter));
                break;
            case InstallMessage.InstallEnd:
                var result = Integer(messageRecord, 3);
                Post(() => model.OnEnd(result));
                break;
            case InstallMessage.FilesInUse:
            case InstallMessage.RMFilesInUse:
                Post(model.OnFilesInUse);
                return MessageResult.Ignore; // занятое заменится после перезагрузки: чужой Revit не закрываем
            case InstallMessage.Error:
            case InstallMessage.FatalExit:
                var error = Format(messageRecord);
                Trace.Write("Ошибка MSI: " + error);
                Post(() => model.OnError(error));
                return Answer(buttons);
        }

        return model.CancelRequested ? MessageResult.Cancel : MessageResult.OK;

        void Post(Action update) => dispatcher.BeginInvoke(update);
    }

    public void Shutdown()
    {
        var model = _model;
        _dispatcher?.BeginInvoke(new Action(() => model?.Finish()));
        _thread?.Join();
    }

    private void Run(SetupInfo info, string log)
    {
        try
        {
            ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
            ToadTheme.Mode = ToadThemeMode.System;
            var dispatcher = Dispatcher.CurrentDispatcher;
            dispatcher.UnhandledException += (_, e) =>
            {
                Trace.Write("Сбой окна: " + e.Exception);
                e.Handled = true;
            };

            var model = new SetupViewModel(info, log);
            model.Started += (_, choice) =>
            {
                _choice = choice;
                _started.Set();
            };
            var window = new InstallerWindow(model);
            window.Closed += (_, _) => dispatcher.BeginInvokeShutdown(DispatcherPriority.Background);
            window.Show();
            _dispatcher = dispatcher;
            _model = model;
            if (info.Mode == SetupMode.Remove) model.Start(SetupAction.Remove);
            Dispatcher.Run();
        }
        catch (Exception exception)
        {
            Trace.Write("Окно не открылось: " + exception);
        }
        finally
        {
            _closed.Set();
        }
    }

    private void Apply(Session session)
    {
        switch (_choice)
        {
            case SetupAction.Repair:
                session["REINSTALL"] = "ALL";
                session["REINSTALLMODE"] = "amus";
                break;
            case SetupAction.Remove:
                session["REMOVE"] = "ALL";
                break;
        }

        // Пропущенное подключение стирает и то, что пришло командной строкой; у подключённого агента строка остаётся в силе.
        if (_choice == SetupAction.Remove || !_model!.NeedsConnect) return;
        session["SERVER"] = _model.ConnectTo?.Server ?? "";
        session["CODE"] = _model.ConnectTo?.Code ?? "";
    }

    /// <summary>Ответ на окно ошибки: не спрашивать, а остановиться — что случилось, скажет страница ошибки.</summary>
    private static MessageResult Answer(MessageButtons buttons) => buttons switch
    {
        MessageButtons.OK => MessageResult.OK,
        MessageButtons.AbortRetryIgnore => MessageResult.Abort,
        MessageButtons.YesNo => MessageResult.No,
        _ => MessageResult.Cancel
    };

    private static int Integer(Record? record, int field) => record == null || record.FieldCount < field || record.IsNull(field) ? 0 : record.GetInteger(field);

    private static string Text(Record? record, int field) => record == null || record.FieldCount < field ? "" : record.GetString(field) ?? "";

    private static string Format(Record? record)
    {
        if (record == null) return "";
        try
        {
            var text = record.ToString();
            if (!string.IsNullOrWhiteSpace(text)) return text.Trim();
        }
        catch (InstallerException)
        {
            // останутся поля как есть
        }

        return string.Join(" ", Enumerable.Range(1, record.FieldCount).Select(i => record.GetString(i)).Where(s => !string.IsNullOrEmpty(s)));
    }
}
