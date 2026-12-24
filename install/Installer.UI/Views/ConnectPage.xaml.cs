namespace Installer.UI.Views;

public partial class ConnectPage
{
    public ConnectPage()
    {
        InitializeComponent();
        Loaded += (_, _) => (ServerBox.Text.Length == 0 ? ServerBox : CodeBox).Focus();
    }
}
