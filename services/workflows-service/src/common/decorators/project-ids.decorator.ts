import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { AuthenticatedEntityWithProjects } from '@/types';
import { z } from 'zod';

const RequestedProjectIdSchema = z.array(z.string()).optional();

/**
 * The projects a request is about: those named in ?projectIds[]=, or else all of the caller's.
 * A caller may name only projects of their own; the admin key may name any.
 */
export const resolveProjectIds = (
  authenticatedEntity: AuthenticatedEntityWithProjects,
  requested: unknown,
) => {
  const userAssociatedProjectIds = authenticatedEntity.projectIds ?? [];
  const requestedProjectIds = RequestedProjectIdSchema.parse(requested);
  const isAdmin = authenticatedEntity.type === 'admin';
  const namesOtherProjects =
    !!requestedProjectIds?.length &&
    requestedProjectIds.some(projectId => !userAssociatedProjectIds.includes(projectId));

  if (namesOtherProjects && !isAdmin) {
    // Says which caller was refused, not which projects exist.
    throw new UnauthorizedException(
      `A requested project is not associated with this ${authenticatedEntity.type}.`,
    );
  }

  return requestedProjectIds?.length ? requestedProjectIds : authenticatedEntity.projectIds;
};

export const ProjectIds = createParamDecorator((data: unknown, ctx: ExecutionContext) => {
  const request = ctx.switchToHttp().getRequest(); // fetch payload project if present

  return resolveProjectIds(
    request.user as AuthenticatedEntityWithProjects,
    request.query.projectIds,
  );
});
