using Shouldly;
using ToadFlow.Server.Clash;
using ToadFlow.Server.Clash.Collisions;
using ToadFlow.Server.Clash.Images;

namespace ToadFlow.Server.Tests;

/// <summary>
///     Версия картинки — по последним слепкам моделей пары, а не по прогону: ночной прогон без перевыгрузки не сбрасывает кеш, а
///     перевыгрузка модели A или B даёт новую картинку.
/// </summary>
public class ImageVersionTests
{
    private static readonly Guid SnapshotA = Guid.NewGuid(), SnapshotB = Guid.NewGuid();

    private static ClashCollision Collision(Guid run, long fingerprintA = 11) => new()
    {
        Id = Guid.NewGuid(), PartId = Guid.NewGuid(), LastFoundRunId = run, ModelA = "a", UniqueIdA = "ua", ModelB = "b", UniqueIdB = "ub",
        FingerprintA = fingerprintA, FingerprintB = 22, X = 1, Y = 2, Z = 3
    };

    private static Dictionary<string, Guid> Latest(Guid? a = null, Guid? b = null, Guid? context = null) =>
        new() { ["a"] = a ?? SnapshotA, ["b"] = b ?? SnapshotB, ["c"] = context ?? Guid.NewGuid() };

    [Test]
    public void NightRun_SameSnapshots_SameImageVersion()
    {
        ImageTarget.VersionOf(Collision(Guid.NewGuid()), Latest()).ShouldBe(ImageTarget.VersionOf(Collision(Guid.NewGuid(), fingerprintA: 99), Latest()));
    }

    [Test]
    public void PairModelReuploaded_NewVersion_ContextModelDoesNotMatter()
    {
        var collision = Collision(Guid.NewGuid());
        var v1 = ImageTarget.VersionOf(collision, Latest());

        ImageTarget.VersionOf(collision, Latest(a: Guid.NewGuid())).ShouldNotBe(v1);
        ImageTarget.VersionOf(collision, Latest(b: Guid.NewGuid())).ShouldNotBe(v1);
        ImageTarget.VersionOf(collision, Latest(context: Guid.NewGuid())).ShouldBe(v1);
    }

    [Test]
    public async Task SnapshotChanged_NewVersion_OldKeptUntilNewReady()
    {
        var collision = Collision(Guid.NewGuid());
        var (v1, v2) = (ImageTarget.VersionOf(collision, Latest()), ImageTarget.VersionOf(collision, Latest(a: Guid.NewGuid())));
        v2.ShouldNotBe(v1);

        var root = Path.Combine(Path.GetTempPath(), "toadflow-image-versions-" + Guid.NewGuid().ToString("N"));
        try
        {
            var (part, id) = (Guid.NewGuid(), Guid.NewGuid());
            await ClashStorage.WriteImageAsync(root, part, id, v1, new MemoryStream([1]), CancellationToken.None);
            // Пока новая не записана, отдаётся старая.
            File.Exists(ClashStorage.ImagePath(root, part, id, v1)).ShouldBeTrue();

            await ClashStorage.WriteImageAsync(root, part, id, v2, new MemoryStream([2]), CancellationToken.None);

            File.Exists(ClashStorage.ImagePath(root, part, id, v2)).ShouldBeTrue();
            File.Exists(ClashStorage.ImagePath(root, part, id, v1)).ShouldBeFalse();
        }
        finally
        {
            if (Directory.Exists(root)) Directory.Delete(root, true);
        }
    }
}
