import { SetMetadata } from '@nestjs/common';

export const ALLOW_TEMPORARY_PASSWORD_KEY = 'allowTemporaryPassword';

/**
 * A route someone with a temporary password can still use: seeing their account and choosing their own password.
 * Every other route behind `JwtAuthGuard` answers `403 password_change_required` until they do.
 */
export const AllowTemporaryPassword = () => SetMetadata(ALLOW_TEMPORARY_PASSWORD_KEY, true);
