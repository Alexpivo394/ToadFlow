using System.ComponentModel;
using System.Windows;
using ToadDesign;

namespace Installer.UI.Views;

/// <summary>Единственное окно установщика; содержимое — по <see cref="SetupViewModel.Page" />.</summary>
public partial class InstallerWindow : ToadWindow
{
    private readonly SetupViewModel _model;

    public InstallerWindow(SetupViewModel model)
    {
        InitializeComponent();
        _model = model;
        DataContext = model;
        model.CloseRequested += (_, _) => Close();
        model.PropertyChanged += (_, e) =>
        {
            if (e.PropertyName == nameof(SetupViewModel.Page)) ShowPage();
        };
        ShowPage();
    }

    private void ShowPage()
    {
        FrameworkElement page = _model.Page switch
        {
            SetupPage.Connect => new ConnectPage(),
            SetupPage.Maintenance => new MaintenancePage(),
            SetupPage.Progress => new ProgressPage(),
            SetupPage.Done => new DonePage(),
            SetupPage.Error => new ErrorPage(),
            _ => new WelcomePage()
        };
        page.DataContext = _model;
        Host.Content = page;
    }

    /// <summary>Alt+F4 во время работы оставил бы MSI без окна: на странице хода есть «Отмена».</summary>
    protected override void OnClosing(CancelEventArgs e)
    {
        if (!_model.CanClose) e.Cancel = true;
        base.OnClosing(e);
    }
}
