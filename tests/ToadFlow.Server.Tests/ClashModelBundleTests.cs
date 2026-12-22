using Alexpivo394.Revit.Clash.Rules;
using Shouldly;
using ToadFlow.Server.Clash.Parts;

namespace ToadFlow.Server.Tests;

/// <summary>Связки моделей в конфигурации части: журнал изменений, разбор черновика, копирование из другой части.</summary>
public class ClashModelBundleTests
{
    private static readonly Guid Bundle = Guid.NewGuid();
    private static readonly Dictionary<string, string> Names = new() { ["ar-p"] = "АР_Паркинг", ["kr-p"] = "КР_Паркинг", ["ov-p"] = "ОВ_Паркинг" };

    private static ClashConfiguration Config(params ModelBundle[] bundles) =>
        new([new SetGroup(Guid.NewGuid(), "АР", GroupSource.OfDiscipline("АР"))], [], [], []) { ModelBundles = bundles };

    private static ClashConfiguration Same(ClashConfiguration c, params ModelBundle[] bundles) => c with { ModelBundles = bundles };

    [Test]
    public void Diff_BundleAdded()
    {
        var before = Config();
        var changes = ConfigurationDiff.Compare(before, Same(before, new ModelBundle(Bundle, "Паркинг", ["ar-p", "kr-p"])), Names);

        changes.ShouldHaveSingleItem().ShouldBe(new ConfigChange(ConfigChangeKind.BundleAdded,
            "Связка «Паркинг» добавлена: модели «АР_Паркинг», «КР_Паркинг» не проверяются между собой"));
    }

    [Test]
    public void Diff_BundleModelAdded_NamesModel()
    {
        var before = Config(new ModelBundle(Bundle, "Паркинг", ["ar-p", "kr-p"]));
        var changes = ConfigurationDiff.Compare(before, Same(before, new ModelBundle(Bundle, "Паркинг", ["ar-p", "ov-p"])), Names);

        changes.ShouldHaveSingleItem().ShouldBe(new ConfigChange(ConfigChangeKind.BundleChanged,
            "Связка «Паркинг»: модели добавлены: «ОВ_Паркинг»; модели убраны: «КР_Паркинг»"));
    }

    [Test]
    public void Diff_BundleRenamed()
    {
        var before = Config(new ModelBundle(Bundle, "Паркинг", ["ar-p"]));
        var changes = ConfigurationDiff.Compare(before, Same(before, new ModelBundle(Bundle, "Подземный паркинг", ["ar-p"])), Names);

        changes.ShouldHaveSingleItem().ShouldBe(new ConfigChange(ConfigChangeKind.BundleChanged, "Связка «Паркинг» переименована в «Подземный паркинг»"));
    }

    [Test]
    public void Diff_BundleRemoved()
    {
        var before = Config(new ModelBundle(Bundle, "Паркинг", ["ar-p"]));

        ConfigurationDiff.Compare(before, Same(before), Names).ShouldHaveSingleItem()
            .ShouldBe(new ConfigChange(ConfigChangeKind.BundleRemoved, "Связка «Паркинг» удалена"));
    }

    [Test]
    public void ModelKeys_IncludeBundleModels() =>
        ConfigurationDiff.ModelKeys(Config(new ModelBundle(Bundle, "Паркинг", ["ar-p"]))).ShouldContain("ar-p");

    [Test]
    public void Draft_NullBundles_Invalid()
    {
        DraftEndpoints.Valid(Config() with { ModelBundles = null! }).ShouldBeNull();
        DraftEndpoints.Valid(Config() with { ModelBundles = [null!] }).ShouldBeNull();
        DraftEndpoints.Valid(Config(new ModelBundle(Bundle, null!, []))).ShouldBeNull();
        DraftEndpoints.Valid(Config(new ModelBundle(Bundle, "П", null!))).ShouldBeNull();
        DraftEndpoints.Valid(Config(new ModelBundle(Bundle, "П", [null!]))).ShouldBeNull();
    }

    [Test]
    public void Draft_WithoutBundles_Accepted() =>
        DraftEndpoints.TryParse("""{"groups":[],"sets":[],"matrix":[],"exclusions":[]}""").ShouldNotBeNull().ModelBundles.ShouldBeEmpty();

    [Test]
    public void CopyFor_Bundles_OnlyTargetModels()
    {
        var source = Config(new ModelBundle(Bundle, "Паркинг", ["ar-p", "kr-p"]), new ModelBundle(Guid.NewGuid(), "Чужой", ["x"]));

        var copy = DraftEndpoints.CopyFor(source, ["АР"], ["kr-p", "other"]);

        copy.ModelBundles.ShouldHaveSingleItem().ShouldBe(new ModelBundle(Bundle, "Паркинг", ["kr-p"]), new BundleComparer());
    }

    private sealed class BundleComparer : IEqualityComparer<ModelBundle>
    {
        public bool Equals(ModelBundle? x, ModelBundle? y) => x!.Id == y!.Id && x.Name == y.Name && x.ModelKeys.SequenceEqual(y.ModelKeys);
        public int GetHashCode(ModelBundle obj) => obj.Id.GetHashCode();
    }
}
