import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ConfigService } from '@nestjs/config';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { AuthService } from './auth.service.js';
import type { JwtPayload } from './jwt-payload.interface.js';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private readonly authService: AuthService,
    config: ConfigService,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      secretOrKey: config.getOrThrow<string>('JWT_SECRET'),
    });
  }

  async validate(payload: JwtPayload) {
    // Tokens issued for vistrace live in its browser storage: they must never act as a full Ibero Data session.
    const user = payload.purpose ? null : await this.authService.validateUser(payload);
    if (!user) {
      throw new UnauthorizedException({ code: 'invalid_token', message: 'Invalid or expired token.' });
    }
    return user;
  }
}
