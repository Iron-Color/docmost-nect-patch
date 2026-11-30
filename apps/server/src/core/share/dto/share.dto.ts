import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
} from 'class-validator';
import {
  ShareAccessMode,
  SHARE_ACCESS_MODES,
} from '@docmost/db/types/share-access.types';

export class CreateShareDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;

  @IsBoolean()
  @IsOptional()
  includeSubPages: boolean;

  @IsOptional()
  @IsBoolean()
  searchIndexing: boolean;

  @IsOptional()
  @IsIn([...SHARE_ACCESS_MODES])
  accessMode?: ShareAccessMode;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  password?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  userIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  groupIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(/^[0-9]{17,20}$/, {
    each: true,
    message: 'Invalid Discord server ID',
  })
  discordGuildIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @Matches(/^[0-9]{17,20}$/, { each: true, message: 'Invalid Discord user ID' })
  discordUserIds?: string[];
}

export class UpdateShareDto extends CreateShareDto {
  @IsString()
  @IsNotEmpty()
  shareId: string;

  @IsString()
  @IsOptional()
  pageId: string;
}

export class ShareIdDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  shareId: string;
}

export class UnlockShareDto extends ShareIdDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(256)
  password: string;
}

export class SpaceIdDto {
  @IsUUID()
  spaceId: string;
}

export class ShareInfoDto {
  @IsString()
  @IsOptional()
  shareId?: string;

  @IsString()
  @IsOptional()
  pageId: string;
}

export class SharePageIdDto {
  @IsString()
  @IsNotEmpty()
  pageId: string;
}
