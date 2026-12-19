-- DropForeignKey
ALTER TABLE `websites` DROP FOREIGN KEY `websites_domainId_fkey`;

-- DropForeignKey
ALTER TABLE `websites` DROP FOREIGN KEY `websites_subdomainId_fkey`;

-- DropIndex
DROP INDEX `websites_domainId_fkey` ON `websites`;

-- DropIndex
DROP INDEX `websites_subdomainId_fkey` ON `websites`;

-- AlterTable
ALTER TABLE `applications` DROP COLUMN `envEncrypted`,
    DROP COLUMN `runtimeVersion`,
    ADD COLUMN `configured` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `runtimeId` VARCHAR(32) NOT NULL,
    MODIFY `startCommand` VARCHAR(1024) NOT NULL;

-- AlterTable
ALTER TABLE `deployments` ADD COLUMN `commitMessage` VARCHAR(512) NULL,
    ADD COLUMN `error` TEXT NULL,
    ADD COLUMN `jobId` VARCHAR(64) NULL,
    ADD COLUMN `trigger` VARCHAR(32) NOT NULL DEFAULT 'manual',
    ADD COLUMN `userId` VARCHAR(191) NULL;

-- AlterTable
ALTER TABLE `git_sources` DROP COLUMN `buildCommand`,
    ADD COLUMN `lastCommitMessage` VARCHAR(512) NULL,
    ADD COLUMN `username` VARCHAR(64) NULL;

-- AlterTable
ALTER TABLE `websites` DROP COLUMN `documentRoot`,
    DROP COLUMN `rootPath`,
    ADD COLUMN `appDir` VARCHAR(255) NOT NULL,
    ADD COLUMN `buildCommands` TEXT NULL,
    ADD COLUMN `envEncrypted` TEXT NULL,
    ADD COLUMN `installDeps` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `laravel` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `lastDeployAt` DATETIME(3) NULL,
    ADD COLUMN `lastError` TEXT NULL,
    ADD COLUMN `nodeRuntime` VARCHAR(32) NULL,
    ADD COLUMN `phpSettings` JSON NULL,
    ADD COLUMN `source` ENUM('UPLOAD', 'GIT') NOT NULL DEFAULT 'UPLOAD',
    ADD COLUMN `spa` BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE INDEX `deployments_status_idx` ON `deployments`(`status`);

-- CreateIndex
CREATE UNIQUE INDEX `websites_domainId_key` ON `websites`(`domainId`);

-- CreateIndex
CREATE UNIQUE INDEX `websites_subdomainId_key` ON `websites`(`subdomainId`);

-- AddForeignKey
ALTER TABLE `websites` ADD CONSTRAINT `websites_domainId_fkey` FOREIGN KEY (`domainId`) REFERENCES `domains`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `websites` ADD CONSTRAINT `websites_subdomainId_fkey` FOREIGN KEY (`subdomainId`) REFERENCES `subdomains`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

