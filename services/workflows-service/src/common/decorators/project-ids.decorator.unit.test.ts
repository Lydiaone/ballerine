import { UnauthorizedException } from '@nestjs/common';
import type { AuthenticatedEntityWithProjects } from '@/types';
import { resolveProjectIds } from './project-ids.decorator';

const reviewer = {
  type: 'user',
  projectIds: ['project-a', 'project-b'],
} as AuthenticatedEntityWithProjects;

describe('resolveProjectIds', () => {
  it("gives all of the caller's projects when none are named", () => {
    expect(resolveProjectIds(reviewer, undefined)).toEqual(['project-a', 'project-b']);
    expect(resolveProjectIds(reviewer, [])).toEqual(['project-a', 'project-b']);
  });

  it("narrows to the caller's own projects that are named", () => {
    expect(resolveProjectIds(reviewer, ['project-b'])).toEqual(['project-b']);
  });

  it('refuses a project of someone else, alone or next to an own one', () => {
    expect(() => resolveProjectIds(reviewer, ['project-c'])).toThrow(UnauthorizedException);
    expect(() => resolveProjectIds(reviewer, ['project-a', 'project-c'])).toThrow(
      UnauthorizedException,
    );
  });

  it('lets the admin key name any project', () => {
    const admin = {
      type: 'admin',
      projectIds: ['*'],
    } as unknown as AuthenticatedEntityWithProjects;

    expect(resolveProjectIds(admin, ['project-c'])).toEqual(['project-c']);
  });

  it('refuses projectIds that are not a list of strings', () => {
    expect(() => resolveProjectIds(reviewer, 'project-a')).toThrow();
  });
});
