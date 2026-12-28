using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ToadFlow.Server.Data.Migrations
{
    /// <inheritdoc />
    public partial class RevitServerLockType : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "lock_type",
                table: "usage_rs_locks",
                type: "integer",
                nullable: true);

            migrationBuilder.AddColumn<int>(
                name: "options",
                table: "usage_rs_locks",
                type: "integer",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "lock_type",
                table: "usage_rs_locks");

            migrationBuilder.DropColumn(
                name: "options",
                table: "usage_rs_locks");
        }
    }
}
