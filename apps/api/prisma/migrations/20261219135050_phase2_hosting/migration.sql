-- AlterTable
ALTER TABLE `certificates` ADD COLUMN `autoRenew` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `hostname` VARCHAR(253) NOT NULL,
    ADD COLUMN `lastCheckedAt` DATETIME(3) NULL,
    ADD COLUMN `lastRenewAttemptAt` DATETIME(3) NULL,
    ADD COLUMN `staging` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `subdomainId` VARCHAR(191) NULL,
    MODIFY `domainId` VARCHAR(191) NULL,
    MODIFY `lastError` TEXT NULL;

-- AlterTable
ALTER TABLE `domains` ADD COLUMN `hsts` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `rootPath` VARCHAR(512) NOT NULL,
    MODIFY `lastError` TEXT NULL;

-- AlterTable
ALTER TABLE `subdomains` ADD COLUMN `hsts` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `rootPath` VARCHAR(512) NOT NULL,
    MODIFY `lastError` TEXT NULL;

-- CreateIndex
CREATE UNIQUE INDEX `certificates_hostname_key` ON `certificates`(`hostname`);

-- CreateIndex
CREATE UNIQUE INDEX `certificates_domainId_key` ON `certificates`(`domainId`);

-- CreateIndex
CREATE UNIQUE INDEX `certificates_subdomainId_key` ON `certificates`(`subdomainId`);

-- AddForeignKey
ALTER TABLE `certificates` ADD CONSTRAINT `certificates_subdomainId_fkey` FOREIGN KEY (`subdomainId`) REFERENCES `subdomains`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

