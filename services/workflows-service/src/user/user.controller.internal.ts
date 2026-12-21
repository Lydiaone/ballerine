import * as common from '@nestjs/common';
import {
  UseGuards,
  NotFoundException,
  BadRequestException,
  UnauthorizedException,
} from '@nestjs/common';
import * as swagger from '@nestjs/swagger';
import { UserService } from './user.service';
import { UserModel } from './user.model';
import { UserCreateDto } from '@/user/dtos/user-create';
import { AdminAuthGuard } from '@/common/guards/admin-auth.guard';
import { ProjectIds } from '@/common/decorators/project-ids.decorator';
import type { TProjectId, TProjectIds } from '@/types';
import { CurrentProject } from '@/common/decorators/current-project.decorator';
import { UserStatus } from '@prisma/client';

@swagger.ApiExcludeController()
@common.Controller('internal/users')
export class UserControllerInternal {
  constructor(protected readonly userService: UserService) {}

  @common.Get()
  @swagger.ApiQuery({ name: 'projectId', type: String })
  @swagger.ApiOkResponse({ type: [UserModel] })
  @swagger.ApiForbiddenResponse()
  async list(
    @ProjectIds() projectIds: TProjectIds,
    @common.Query('projectId') projectId: string,
  ): Promise<UserModel[]> {
    return this.userService.list(
      {
        where: { status: UserStatus.Active },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          avatarUrl: true,
          updatedAt: true,
          createdAt: true,
          roles: true,
          status: true,
          lastActiveAt: true,
        },
      },
      this.toListedProjects(projectId, projectIds),
    );
  }

  // A project the caller is in; naming another one is refused, as on the cases' routes.
  private toListedProjects(projectId: string | undefined, projectIds: TProjectIds) {
    if (!projectId) return projectIds;

    if (!projectIds?.includes(projectId)) throw new UnauthorizedException('Unauthorized');

    return [projectId];
  }

  @common.Get(':id')
  @UseGuards(AdminAuthGuard)
  @swagger.ApiParam({ name: 'id', type: String, description: 'User ID' })
  @swagger.ApiOkResponse({ type: UserModel })
  @swagger.ApiNotFoundResponse({ description: 'User not found' })
  @swagger.ApiForbiddenResponse()
  async getById(@common.Param('id') id: string): Promise<UserModel> {
    return this.userService.getByIdUnscoped(id, {
      select: {
        id: true,
        firstName: true,
        lastName: true,
        email: true,
        phone: true,
        avatarUrl: true,
        updatedAt: true,
        createdAt: true,
        roles: true,
        status: true,
        lastActiveAt: true,
      },
    });
  }

  @common.Post()
  @swagger.ApiCreatedResponse({ type: [UserModel] })
  @UseGuards(AdminAuthGuard)
  @swagger.ApiForbiddenResponse()
  async create(
    @common.Body() userCreateInfo: UserCreateDto,
    @CurrentProject() currentProjectId: TProjectId,
  ) {
    // Only the form's fields: the body reaches the database, and the others (two-factor secret,
    // lock, session version) are set through scripts/reviewer.ts.
    const { projectIds, email, firstName, lastName, password, roles } = userCreateInfo;

    return this.userService.create(
      {
        data: { email, firstName, lastName, password, roles },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          roles: true,
          workflowRuntimeData: true,
        },
      },
      projectIds?.[0] || currentProjectId,
    );
  }

  @common.Put(':id')
  @UseGuards(AdminAuthGuard)
  @swagger.ApiParam({ name: 'id', type: String, description: 'User ID' })
  @swagger.ApiOkResponse({ type: UserModel })
  @swagger.ApiNotFoundResponse({ description: 'User not found' })
  @swagger.ApiForbiddenResponse()
  async update(
    @common.Param('id') id: string,
    @common.Body()
    updateData: Partial<{
      firstName: string;
      lastName: string;
      phone: string;
      avatarUrl: string;
      roles: string[];
      status: UserStatus;
    }>,
  ): Promise<UserModel> {
    try {
      // Check if user exists
      const existingUser = await this.userService.getByIdUnscoped(id, {});

      if (!existingUser) {
        throw new NotFoundException(`User with ID ${id} not found`);
      }

      if (updateData && 'password' in updateData) {
        throw new BadRequestException(
          'A password is changed with scripts/reviewer.ts reset, which also sets up two-factor sign-in',
        );
      }

      // Only the fields above: the body reaches the database, and the others (password,
      // two-factor secret, lock, session version) are changed through scripts/reviewer.ts.
      const { firstName, lastName, phone, avatarUrl, roles, status } = updateData ?? {};
      const data = { firstName, lastName, phone, avatarUrl, roles, status };

      // Update user
      return await this.userService.updateById(id, {
        data: {
          ...data,
          // A change of status ends the reviewer's sessions, also when it is set back to active.
          ...(status !== undefined ? { sessionVersion: { increment: 1 } } : {}),
        },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          avatarUrl: true,
          updatedAt: true,
          createdAt: true,
          roles: true,
          status: true,
          lastActiveAt: true,
        },
      });
    } catch (error) {
      if (error instanceof NotFoundException || error instanceof BadRequestException) {
        throw error;
      }

      throw new BadRequestException('Failed to update user');
    }
  }

  @common.Delete(':id')
  @UseGuards(AdminAuthGuard)
  @swagger.ApiParam({ name: 'id', type: String, description: 'User ID' })
  @swagger.ApiOkResponse({ description: 'User deleted successfully' })
  @swagger.ApiNotFoundResponse({ description: 'User not found' })
  @swagger.ApiForbiddenResponse()
  async delete(@common.Param('id') id: string): Promise<{ success: boolean }> {
    try {
      // Check if user exists
      const existingUser = await this.userService.getByIdUnscoped(id, {});

      if (!existingUser) {
        throw new NotFoundException(`User with ID ${id} not found`);
      }

      // Soft delete by setting status to Deleted
      await this.userService.updateById(id, {
        data: { status: UserStatus.Deleted, sessionVersion: { increment: 1 } },
      });

      return { success: true };
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }

      throw new BadRequestException('Failed to delete user');
    }
  }

  @common.Post(':id/block')
  @UseGuards(AdminAuthGuard)
  @swagger.ApiParam({ name: 'id', type: String, description: 'User ID' })
  @swagger.ApiOkResponse({ type: UserModel })
  @swagger.ApiNotFoundResponse({ description: 'User not found' })
  @swagger.ApiForbiddenResponse()
  async blockUser(@common.Param('id') id: string): Promise<UserModel> {
    try {
      // Check if user exists
      const existingUser = await this.userService.getByIdUnscoped(id, {});

      if (!existingUser) {
        throw new NotFoundException(`User with ID ${id} not found`);
      }

      // Block user
      return await this.userService.updateById(id, {
        data: { status: UserStatus.Blocked, sessionVersion: { increment: 1 } },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          avatarUrl: true,
          updatedAt: true,
          createdAt: true,
          roles: true,
          status: true,
          lastActiveAt: true,
        },
      });
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }

      throw new BadRequestException('Failed to block user');
    }
  }

  @common.Post(':id/unblock')
  @UseGuards(AdminAuthGuard)
  @swagger.ApiParam({ name: 'id', type: String, description: 'User ID' })
  @swagger.ApiOkResponse({ type: UserModel })
  @swagger.ApiNotFoundResponse({ description: 'User not found' })
  @swagger.ApiForbiddenResponse()
  async unblockUser(@common.Param('id') id: string): Promise<UserModel> {
    try {
      // Check if user exists
      const existingUser = await this.userService.getByIdUnscoped(id, {});

      if (!existingUser) {
        throw new NotFoundException(`User with ID ${id} not found`);
      }

      // Unblock user
      return await this.userService.updateById(id, {
        // Sessions from before the block stay ended.
        data: { status: UserStatus.Active, sessionVersion: { increment: 1 } },
        select: {
          id: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          avatarUrl: true,
          updatedAt: true,
          createdAt: true,
          roles: true,
          status: true,
          lastActiveAt: true,
        },
      });
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }

      throw new BadRequestException('Failed to unblock user');
    }
  }
}
