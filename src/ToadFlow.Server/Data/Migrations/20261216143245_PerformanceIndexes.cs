using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ToadFlow.Server.Data.Migrations
{
    /// <inheritdoc />
    public partial class PerformanceIndexes : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateIndex(
                name: "ix_jobs_status_finished_at",
                table: "jobs",
                columns: new[] { "status", "finished_at" });

            migrationBuilder.CreateIndex(
                name: "ix_clash_collision_events_returned",
                table: "clash_collision_events",
                columns: new[] { "at", "collision_id" },
                filter: "kind = 'Status' AND to_status = 'Returned'");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropIndex(
                name: "ix_jobs_status_finished_at",
                table: "jobs");

            migrationBuilder.DropIndex(
                name: "ix_clash_collision_events_returned",
                table: "clash_collision_events");
        }
    }
}
