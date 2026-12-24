using Installer.UI;
using Shouldly;

namespace ToadFlow.RevitServer.Agent.Tests.Installer;

/// <summary>Последовательности сообщений — из настоящей установки и обновления, записанных на Windows 11.</summary>
public class ProgressCounterTests
{
    private static double Send(ProgressCounter counter, params int[] fields)
    {
        counter.OnProgress(fields);
        return counter.Progress;
    }

    [Test]
    public void EmptyStart_ThenHugeStep_StaysAtZero()
    {
        var counter = new ProgressCounter();
        Send(counter, 0, 0, 0, 0);
        Send(counter, 2, 32259544, 0, 0).ShouldBe(0);
        counter.Executing.ShouldBeFalse();
    }

    [Test]
    public void EmptyStart_InsideExecution_DoesNotLoseProgress()
    {
        var counter = new ProgressCounter();
        Send(counter, 0, 1000, 0, 1);
        Send(counter, 2, 1000, 0, 1).ShouldBe(0.1, 0.001);
        Send(counter, 0, 1000, 0, 0);
        var half = Send(counter, 2, 500, 0, 0);
        half.ShouldBe(0.505, 0.001);
        Send(counter, 0, 0, 0, 0).ShouldBe(half);
        Send(counter, 2, 0, 0, 0).ShouldBe(half);
        Send(counter, 2, 250, 0, 0).ShouldBeInRange(0.6, 0.8);
        counter.Executing.ShouldBeTrue();
    }

    [Test]
    public void Upgrade_RemovalOfOldVersion_StillMoves()
    {
        var counter = new ProgressCounter();
        Send(counter, 0, 1000, 0, 0);
        var installed = Send(counter, 2, 1000, 0, 0);
        installed.ShouldBeInRange(0.85, 0.95);
        Send(counter, 0, 6641, 0, 1);
        Send(counter, 2, 6641, 0, 1).ShouldBe(installed);
        Send(counter, 0, 5472000, 0, 0);
        Send(counter, 2, 2736000, 0, 0).ShouldBeGreaterThan(installed);
        Send(counter, 2, 2736000, 0, 0).ShouldBeLessThan(1);
    }

    [Test]
    public void Rollback_DoesNotJumpForward()
    {
        var counter = new ProgressCounter();
        Send(counter, 0, 1000, 0, 0);
        var before = Send(counter, 2, 300, 0, 0);
        Send(counter, 0, 1000, 1, 0).ShouldBe(before);
        Send(counter, 2, 500, 0, 0).ShouldBe(before);
    }
}
