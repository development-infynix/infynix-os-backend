import { ArrayMaxSize, ArrayUnique, IsArray, IsString, Length } from 'class-validator';

/** A role's complete permission list; empty means none. */
export class SetRoleAccessDto {
  @IsArray()
  @ArrayUnique()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  @Length(1, 80, { each: true })
  keys: string[];
}
