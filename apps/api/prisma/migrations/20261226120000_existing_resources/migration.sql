-- AlterTable
ALTER TABLE `backups` ADD COLUMN `engine` VARCHAR(16) NULL,
    ADD COLUMN `sourcePath` VARCHAR(1024) NULL,
    MODIFY `kind` ENUM('FILES', 'DATABASE', 'FULL', 'CONFIG') NOT NULL,
    MODIFY `trigger` ENUM('MANUAL', 'SCHEDULED', 'PRE_RESTORE', 'PRE_DELETE') NOT NULL DEFAULT 'MANUAL';

-- Mevcut veritabanı yedekleri MySQL içindir
UPDATE `backups` SET `engine` = 'mysql' WHERE `kind` = 'DATABASE';

-- CreateTable
CREATE TABLE `restores` (
    `id` VARCHAR(191) NOT NULL,
    `backupId` VARCHAR(32) NULL,
    `kind` VARCHAR(16) NOT NULL,
    `target` VARCHAR(255) NOT NULL,
    `sourceFile` VARCHAR(1024) NULL,
    `status` ENUM('QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED') NOT NULL DEFAULT 'QUEUED',
    `message` VARCHAR(2048) NULL,
    `preRestoreBackupId` VARCHAR(32) NULL,
    `username` VARCHAR(64) NULL,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt` DATETIME(3) NULL,

    INDEX `restores_startedAt_idx`(`startedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
