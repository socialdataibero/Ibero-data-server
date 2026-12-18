import { Body, Controller, Get, HttpCode, HttpStatus, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard.js';
import { SysadminGuard } from '../../shared/guards/sysadmin.guard.js';
import { SysadminOnly } from '../../shared/decorators/sysadmin.decorator.js';
import { AllowTemporaryPassword } from '../../shared/decorators/allow-temporary-password.decorator.js';
import { CurrentUser } from '../../shared/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/jwt-payload.interface.js';
import { AuthRateLimitGuard } from '../auth/auth-rate-limit.guard.js';
import { UsersService } from './users.service.js';
import { UpdateProfileDto } from './dto/update-profile.dto.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { ListAccountsDto } from './dto/list-accounts.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';

@Controller('users')
@UseGuards(JwtAuthGuard)
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  @Get('me')
  @AllowTemporaryPassword()
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.findById(user.id);
  }

  @Patch('me')
  updateMe(@CurrentUser() user: AuthenticatedUser, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(user.id, dto.fullName);
  }

  @Patch('me/password')
  @AllowTemporaryPassword()
  @UseGuards(AuthRateLimitGuard)
  changePassword(@CurrentUser() user: AuthenticatedUser, @Body() dto: ChangePasswordDto) {
    return this.usersService.changePassword(user.id, dto.currentPassword, dto.newPassword);
  }

  @Get('me/organizations')
  myOrganizations(@CurrentUser() user: AuthenticatedUser) {
    return this.usersService.findMemberships(user.id);
  }

  // Accounts: only the sysadmin, never on their own account.

  @Get()
  @UseGuards(SysadminGuard)
  @SysadminOnly()
  listAccounts(@Query() query: ListAccountsDto) {
    return this.usersService.listAccounts(query);
  }

  @Post(':userId/deactivate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SysadminGuard)
  @SysadminOnly()
  deactivate(@Param('userId') userId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.usersService.setActive(user.id, userId, false);
  }

  @Post(':userId/reactivate')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SysadminGuard)
  @SysadminOnly()
  reactivate(@Param('userId') userId: string, @CurrentUser() user: AuthenticatedUser) {
    return this.usersService.setActive(user.id, userId, true);
  }

  @Post(':userId/password')
  @HttpCode(HttpStatus.OK)
  @UseGuards(SysadminGuard)
  @SysadminOnly()
  resetPassword(
    @Param('userId') userId: string,
    @Body() dto: ResetPasswordDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.usersService.resetPassword(user.id, userId, dto.password);
  }
}
