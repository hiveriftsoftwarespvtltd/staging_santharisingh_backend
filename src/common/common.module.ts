import { Global, Module } from '@nestjs/common';
import { AuditService } from './services/audit.service';
import { MailerService } from './services/mailer.service';

@Global()
@Module({
  providers: [AuditService, MailerService],
  exports: [AuditService, MailerService],
})
export class CommonModule {}
