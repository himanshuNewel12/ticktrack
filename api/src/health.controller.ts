import { Controller, Get, Head } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from './auth/decorators/public.decorator';

/** Public liveness endpoint for deploy checks / load balancers: GET|HEAD /api/v1 and /api/v1/health */
@Public()
@SkipThrottle()
@Controller({ version: '1' })
export class HealthController {
  @Get(['', 'health'])
  @Head(['', 'health'])
  health() {
    return { status: 'ok', timestamp: new Date().toISOString() };
  }
}
