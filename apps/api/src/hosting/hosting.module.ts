import { Module } from '@nestjs/common';
import { DomainsService } from './domains.service';
import { ExternalSitesService } from './external-sites.service';
import { DomainsController, HostingController, SslController, SubdomainsController } from './hosting.controllers';
import { KeyedLock } from './keyed-lock';
import { ServerAddressService } from './server-address.service';
import { SitesService } from './sites.service';
import { SslService } from './ssl.service';
import { SubdomainsService } from './subdomains.service';

@Module({
  controllers: [HostingController, DomainsController, SubdomainsController, SslController],
  providers: [KeyedLock, ServerAddressService, ExternalSitesService, SitesService, DomainsService, SubdomainsService, SslService],
  exports: [SitesService, KeyedLock],
})
export class HostingModule {}
