import { IsEnum } from 'class-validator';
import { OrgRole } from '@prisma/client';
import { PersonDto } from './person.dto.js';

/** A person to add to an organization, with their role in it. */
export class AddMemberByEmailDto extends PersonDto {
  @IsEnum(OrgRole)
  role!: OrgRole;
}
