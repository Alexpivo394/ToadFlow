using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace ToadFlow.Server.Usage.RevitServers;

internal static class RsModel
{
    public static void Configure(ModelBuilder model)
    {
        model.Entity<RsCode>(code =>
        {
            code.ToTable("usage_rs_codes");
            code.HasKey(c => c.Code);
            code.Property(c => c.Code).HasMaxLength(20);
        });

        model.Entity<RsServer>(server =>
        {
            server.ToTable("usage_rs_servers");
            server.Property(s => s.Id).ValueGeneratedNever();
            server.Property(s => s.Name).HasMaxLength(100);
            server.Property(s => s.NameKey).HasMaxLength(100);
            server.Property(s => s.KeyHash).HasMaxLength(64);
            server.Property(s => s.DisksJson).HasColumnType("jsonb").HasColumnName("disks");
            server.Property(s => s.ServicesJson).HasColumnType("jsonb").HasColumnName("services");
            server.Property(s => s.CollectorsJson).HasColumnType("jsonb").HasColumnName("collectors");
            server.HasIndex(s => s.NameKey).IsUnique();
        });

        model.Entity<RsMinute>(minute => Point(minute, "usage_rs_minutes"));
        model.Entity<RsHour>(hour => Point(hour, "usage_rs_hours"));

        model.Entity<RsOperation>(operation =>
        {
            operation.ToTable("usage_rs_operations");
            operation.Property(o => o.Id).ValueGeneratedNever();
            operation.Property(o => o.Kind).HasMaxLength(16);
            operation.Property(o => o.Outcome).HasMaxLength(16);
            operation.Property(o => o.UserName).HasMaxLength(200);
            operation.Property(o => o.RedoUserName).HasMaxLength(200);
            operation.Property(o => o.MachineKey).HasMaxLength(100);
            operation.Property(o => o.MachineName).HasMaxLength(100);
            operation.Property(o => o.RedoMachineKey).HasMaxLength(100);
            operation.Property(o => o.Method).HasMaxLength(100);
            operation.HasIndex(o => new { o.ServerId, o.StartedAt });
            operation.HasIndex(o => new { o.ServerId, o.ModelGuid, o.StartedAt });
            operation.HasIndex(o => new { o.MachineKey, o.StartedAt });
            operation.HasOne<RsServer>().WithMany().HasForeignKey(o => o.ServerId).OnDelete(DeleteBehavior.Cascade);
        });

        model.Entity<RsError>(error =>
        {
            error.ToTable("usage_rs_errors");
            error.HasKey(e => new { e.ServerId, e.Year, e.Source, e.Kind, e.At });
            error.Property(e => e.Source).HasMaxLength(50);
            error.Property(e => e.Kind).HasMaxLength(100);
            error.HasIndex(e => new { e.ServerId, e.At });
            error.HasOne<RsServer>().WithMany().HasForeignKey(e => e.ServerId).OnDelete(DeleteBehavior.Cascade);
        });

        model.Entity<RsModelRow>(row =>
        {
            row.ToTable("usage_rs_models");
            row.HasKey(m => new { m.ServerId, m.Year, m.Guid });
            row.HasIndex(m => new { m.ServerId, m.PathKey });
            row.HasOne<RsServer>().WithMany().HasForeignKey(m => m.ServerId).OnDelete(DeleteBehavior.Cascade);
        });

        model.Entity<RsModelDay>(day =>
        {
            day.ToTable("usage_rs_model_days");
            day.HasKey(d => new { d.ServerId, d.Year, d.Guid, d.Day });
            day.HasIndex(d => new { d.ServerId, d.Day });
            day.HasOne<RsServer>().WithMany().HasForeignKey(d => d.ServerId).OnDelete(DeleteBehavior.Cascade);
        });

        model.Entity<RsLock>(row =>
        {
            row.ToTable("usage_rs_locks");
            row.HasKey(l => new { l.ServerId, l.Year, l.Path });
            row.Property(l => l.UserName).HasMaxLength(200);
            row.HasOne<RsServer>().WithMany().HasForeignKey(l => l.ServerId).OnDelete(DeleteBehavior.Cascade);
        });
        model.Entity<RsAdminLock>(row =>
        {
            row.ToTable("usage_rs_admin_locks");
            row.HasKey(l => new { l.ServerId, l.Year, l.Path });
            row.HasOne<RsServer>().WithMany().HasForeignKey(l => l.ServerId).OnDelete(DeleteBehavior.Cascade);
        });
    }

    private static void Point<T>(EntityTypeBuilder<T> point, string table) where T : RsPoint
    {
        point.ToTable(table);
        point.HasKey(p => new { p.ServerId, p.Year, p.At });
        point.Property(p => p.DisksJson).HasColumnType("jsonb").HasColumnName("disks");
        point.Property(p => p.KindsJson).HasColumnType("jsonb").HasColumnName("kinds");
        point.HasIndex(p => p.At);
        point.HasOne<RsServer>().WithMany().HasForeignKey(p => p.ServerId).OnDelete(DeleteBehavior.Cascade);
    }
}
