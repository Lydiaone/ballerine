import { ApiProperty } from '@nestjs/swagger';
import { IsArray, IsObject, IsOptional, IsString } from 'class-validator';
import { WorkflowRuntimeDataStatus } from '@prisma/client';
import type { TStateTags } from '@ballerine/common';

export class WorkflowDefinitionUpdateInput {
  @ApiProperty({
    required: false,
    type: String,
  })
  @IsString()
  @IsOptional()
  state?: string;

  @ApiProperty({
    required: false,
    type: 'object',
  })
  @IsObject()
  @IsOptional()
  context?: any;

  @ApiProperty({
    required: false,
    type: 'string',
  })
  @IsString()
  @IsOptional()
  status?: WorkflowRuntimeDataStatus;

  @ApiProperty({
    required: false,
    type: 'array',
    items: {
      type: 'string',
    },
  })
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  tags?: TStateTags;

  @ApiProperty({
    required: false,
    type: 'string',
  })
  @IsString()
  @IsOptional()
  resolvedAt?: Date | null;

  @IsString()
  @IsOptional()
  assigneeId?: string;
}

/**
 * The fields of a case a PATCH may change, and nothing else of what was sent. The request body
 * is not cut down to the fields above by validation, and the update writes whatever it is given:
 * a case's config, for one, names the addresses its data and the webhook secret are sent to.
 */
export const toCaseUpdate = ({
  state,
  context,
  status,
  tags,
  resolvedAt,
  assigneeId,
}: WorkflowDefinitionUpdateInput): WorkflowDefinitionUpdateInput => ({
  ...(state !== undefined && { state }),
  ...(context !== undefined && { context }),
  ...(status !== undefined && { status }),
  ...(tags !== undefined && { tags }),
  ...(resolvedAt !== undefined && { resolvedAt }),
  ...(assigneeId !== undefined && { assigneeId }),
});
