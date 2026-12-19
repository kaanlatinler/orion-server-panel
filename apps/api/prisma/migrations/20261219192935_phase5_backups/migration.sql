-- AlterTable
ALTER TABLE `backups` ADD COLUMN `note` VARCHAR(255) NULL,
    ADD COLUMN `restoredAt` DATETIME(3) NULL,
    ADD COLUMN `siteId` VARCHAR(32) NULL,
    ADD COLUMN `siteKind` VARCHAR(16) NULL,
    ADD COLUMN `trigger` ENUM('MANUAL', 'SCHEDULED', 'PRE_RESTORE') NOT NULL DEFAULT 'MANUAL';

-- CreateIndex
CREATE INDEX `backups_kind_target_idx` ON `backups`(`kind`, `target`);
