import { Injectable, NestInterceptor, ExecutionContext, CallHandler } from '@nestjs/common';
import { Observable } from 'rxjs';
import { map } from 'rxjs/operators';

/** Cost and financial fields hidden from everyone except ADMIN and HR (finding F-14). */
const MASKED_FIELDS = [
  'baseCostPerHour',
  'billingRatePerHour',
  'budgetCost',
  'budgetHours',
  'revenue',
];

/** Never returned to anyone. */
const REMOVED_FIELDS = ['password', 'passwordResetToken', 'passwordResetExpires', 'otpHash', 'tokenHash'];

@Injectable()
export class SensitiveDataInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    // user.role is a string (set by JWT strategy), not an object
    const userRole: string = request.user?.role;

    return next.handle().pipe(
      map(data => this.maskSensitiveFields(data, userRole))
    );
  }

  private maskSensitiveFields(data: any, role: string): any {
    if (!data || data instanceof Date) return data;

    const privileged = role === 'ADMIN' || role === 'HR';

    if (Array.isArray(data)) {
      return data.map(item => this.maskSensitiveFields(item, role));
    }

    // Only plain objects are walked; Prisma Decimal, Buffer, streams etc. pass through.
    if (typeof data === 'object') {
      const proto = Object.getPrototypeOf(data);
      if (proto !== Object.prototype && proto !== null) return data;
    }

    if (typeof data === 'object') {
      const masked = { ...data };

      for (const field of REMOVED_FIELDS) {
        if (field in masked) delete masked[field];
      }
      if (privileged) {
        for (const key in masked) {
          if (masked[key] && typeof masked[key] === 'object' && !(masked[key] instanceof Date)) {
            masked[key] = this.maskSensitiveFields(masked[key], role);
          }
        }
        return masked;
      }

      for (const field of MASKED_FIELDS) {
        if (field in masked) masked[field] = '***';
      }

      // Recursive masking for nested objects
      for (const key in masked) {
        if (masked[key] && typeof masked[key] === 'object' && !(masked[key] instanceof Date)) {
          masked[key] = this.maskSensitiveFields(masked[key], role);
        }
      }
      
      return masked;
    }

    return data;
  }
}
