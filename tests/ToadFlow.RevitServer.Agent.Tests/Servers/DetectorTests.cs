using Shouldly;
using ToadFlow.RevitServer.Agent.Servers;

namespace ToadFlow.RevitServer.Agent.Tests.Servers;

public class DetectorTests
{
    [Test]
    public void Years_And_ModelFolderFromSettings()
    {
        using var temp = new TempFolder();
        temp.Folder(@"Data\Autodesk\Revit Server 2022\Logs");
        temp.Folder(@"Data\Autodesk\Revit Server 2024\Logs");
        temp.Folder(@"Data\Autodesk\Revit Server 2023"); // удалён, папка осталась
        temp.Folder(@"Data\Autodesk\Revit Server Tools\Logs");
        temp.File(@"Store\Projects\super.lock");
        temp.Folder(@"Fake\Projects"); // похожее имя, но не хранилище
        temp.File(@"Programs\Autodesk\Revit Server 2024\Services\Web.config",
            $"""<add key="a" value="{temp.Path}\Fake\Projects"/><add key="Root" value="{temp.Path}\Store\Projects"/>""");

        var found = new RevitServerDetector(System.IO.Path.Combine(temp.Path, "Data"), System.IO.Path.Combine(temp.Path, "Programs")).Find();

        found.Select(s => s.Year).ShouldBe([2022, 2024]);
        found[0].Models.ShouldBeNull();
        found[1].Models.ShouldBe(System.IO.Path.Combine(temp.Path, @"Store\Projects"));
    }

    [Test]
    public void NoRevitServer_Empty()
    {
        using var temp = new TempFolder();
        new RevitServerDetector(temp.Path, temp.Path).Find().ShouldBeEmpty();
    }

    [Test]
    public void Pools_StartedAndStopped()
    {
        const string output = """
            APPPOOL "DefaultAppPool" (MgdVersion:v4.0,MgdMode:Integrated,state:Started)
            APPPOOL "RevitServerAppPool2024" (MgdVersion:v4.0,MgdMode:Integrated,state:Stopped)
            """;
        WindowsServiceState.ParsePools(output).ShouldBe(new Dictionary<string, bool> { ["DefaultAppPool"] = true, ["RevitServerAppPool2024"] = false }, ignoreOrder: true);
    }

    /// <summary>На машине без Revit Server служб нет — и сбоя нет.</summary>
    [Test]
    public void Services_Missing_NotReported() => new WindowsServiceState().Read([2099]).ShouldNotContain(s => s.Year == 2099);
}
