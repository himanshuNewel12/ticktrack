import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Marks a route as reachable without a token. Authentication is the default for every
 * route (global JwtAuthGuard); only handlers carrying this marker skip it.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
