import { Transform } from 'class-transformer';
import { IsString, MaxLength, ValidateIf } from 'class-validator';

/** What can change of a resource: its title. `null` or blank takes it away. */
export class UpdateResourceDto {
  @ValidateIf((dto: UpdateResourceDto) => dto.title !== null)
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'title must be a string.' })
  @MaxLength(200, { message: 'title must be at most 200 characters long.' })
  title!: string | null;
}
