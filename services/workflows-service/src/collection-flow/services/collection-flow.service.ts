import { BusinessService } from '@/business/business.service';
import { UpdateFlowDto } from '@/collection-flow/dto/update-flow-input.dto';
import { FlowConfigurationModel } from '@/collection-flow/models/flow-configuration.model';
import { UiDefDefinition, UiSchemaStep } from '@/collection-flow/models/flow-step.model';
import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { type ITokenScope } from '@/common/decorators/token-scope.decorator';
import { CustomerService } from '@/customer/customer.service';
import { TCustomerWithFeatures } from '@/customer/types';
import { EndUserService } from '@/end-user/end-user.service';
import { TranslationService } from '@/providers/translation/translation.service';
import type { TProjectId, TProjectIds } from '@/types';
import { UiDefinitionService } from '@/ui-definition/ui-definition.service';
import { WorkflowRuntimeDataRepository } from '@/workflow/workflow-runtime-data.repository';
import { WorkflowService } from '@/workflow/workflow.service';
import {
  DefaultContextSchema,
  TCollectionFlowConfig,
  TCollectionFlowState,
} from '@ballerine/common';
import { BUILT_IN_EVENT } from '@ballerine/workflow-core';
import { Injectable } from '@nestjs/common';
import { EndUser, Prisma, WorkflowRuntimeData } from '@prisma/client';
import { CollectionFlowStateService } from './collection-flow-state.service';

@Injectable()
export class CollectionFlowService {
  constructor(
    protected readonly logger: AppLoggerService,
    protected readonly endUserService: EndUserService,
    protected readonly workflowRuntimeDataRepository: WorkflowRuntimeDataRepository,
    protected readonly workflowService: WorkflowService,
    protected readonly businessService: BusinessService,
    protected readonly uiDefinitionService: UiDefinitionService,
    protected readonly customerService: CustomerService,
    protected readonly collectionFlowStateService: CollectionFlowStateService,
  ) {}

  async getCustomerDetails(projectId: TProjectId): Promise<TCustomerWithFeatures> {
    return this.customerService.getByProjectId(projectId);
  }

  // What the person entered about themselves. Screening results, monitoring and the approval
  // state stay with the reviewer: showing them to the person screened would tip them off.
  async getUser(endUserId: string, projectId: TProjectId) {
    return await this.endUserService.getById(
      endUserId,
      {
        select: {
          id: true,
          isContactPerson: true,
          firstName: true,
          lastName: true,
          email: true,
          phone: true,
          country: true,
          dateOfBirth: true,
          avatarUrl: true,
          nationalId: true,
          gender: true,
          nationality: true,
          passportNumber: true,
          address: true,
          additionalInfo: true,
        },
      },
      [projectId],
    );
  }

  async getFlowConfiguration(
    workflowDefinitionId: string,
    context: WorkflowRuntimeData['context'],
    language: string,
    projectIds: TProjectIds,
    tokenScope: ITokenScope,
    args?: Prisma.UiDefinitionFindFirstOrThrowArgs,
  ): Promise<FlowConfigurationModel> {
    const workflowDefinition = await this.workflowService.getWorkflowDefinitionById(
      workflowDefinitionId,
      {},
      projectIds,
    );

    const uiDefinition = await this.uiDefinitionService.getByWorkflowDefinitionId(
      workflowDefinition.id,
      'collection_flow' as const,
      projectIds,
      args,
    );

    const workflowRuntimeData = await this.workflowRuntimeDataRepository.findById(
      tokenScope.workflowRuntimeDataId,
      {},
      projectIds,
    );

    const translationService = new TranslationService(
      this.uiDefinitionService.getTranslationServiceResources(uiDefinition),
    );

    await translationService.init();

    return {
      id: workflowDefinition.id,
      config: workflowDefinition.config,
      uiOptions: uiDefinition.uiOptions,
      uiSchema: {
        // @ts-expect-error - error from Prisma types fix
        elements: this.uiDefinitionService.traverseUiSchema(
          // @ts-expect-error - error from Prisma types fix
          uiDefinition.uiSchema.elements,
          context,
          language,
          translationService,
        ) as UiSchemaStep[],
        theme: uiDefinition.theme,
      },
      definition: uiDefinition.definition
        ? (uiDefinition.definition as unknown as UiDefDefinition)
        : undefined,
      version: uiDefinition.version,
      metadata: {
        businessId: workflowRuntimeData.businessId,
        entityId: tokenScope.endUserId,
      },
    };
  }

  async getActiveFlow(workflowRuntimeId: string, projectIds: TProjectIds) {
    this.logger.log(`Getting active workflow ${workflowRuntimeId}`);

    const workflowData = await this.workflowRuntimeDataRepository.findById(
      workflowRuntimeId,
      {},
      projectIds,
    );

    this.logger.log('Active workflow', {
      workflowId: workflowData ? workflowData.id : null,
    });

    return workflowData ? workflowData : null;
  }

  async updateWorkflowRuntimeLanguage(language: string, tokenScope: ITokenScope) {
    const workflowRuntime = await this.workflowService.getWorkflowRuntimeDataById(
      tokenScope.workflowRuntimeDataId,
      {},
      [tokenScope.projectId] as TProjectIds,
    );

    return await this.workflowService.updateWorkflowRuntimeLanguage(
      workflowRuntime.id,
      language,
      tokenScope.projectId,
    );
  }

  async syncWorkflow(payload: UpdateFlowDto, tokenScope: ITokenScope) {
    if (payload.data.endUser && tokenScope.endUserId) {
      const { ballerineEntityId: _, ...endUserData } = payload.data.endUser;
      await this.endUserService.updateById(tokenScope.endUserId, {
        data: endUserData,
      });
    }

    if (payload.data.ballerineEntityId && payload.data.business) {
      await this.businessService.updateById(payload.data.ballerineEntityId, {
        data: payload.data.business,
      });
    }

    await this.collectionFlowStateService.updateCollectionFlowState(
      tokenScope.workflowRuntimeDataId,
      (payload.data.context.collectionFlow as TCollectionFlowState).state,
      [tokenScope.projectId],
    );

    return await this.workflowService.event(
      {
        id: tokenScope.workflowRuntimeDataId,
        name: BUILT_IN_EVENT.UPDATE_CONTEXT,
        payload: {
          context: payload.data.context,
        },
      },
      [tokenScope.projectId],
      tokenScope.projectId,
    );
  }

  async getCollectionFlowContext(
    tokenScope: ITokenScope,
  ): Promise<{ context: DefaultContextSchema; config: TCollectionFlowConfig }> {
    const workflowRuntimeData = await this.workflowService.getWorkflowRuntimeDataById(
      tokenScope.workflowRuntimeDataId,
      { select: { context: true, state: true, config: true } },
      [tokenScope.projectId],
    );
    const computedCollectionFlowState =
      await this.collectionFlowStateService.getCollectionFlowState(
        tokenScope.workflowRuntimeDataId,
        [tokenScope.projectId],
      );

    const { collectionFlow, ...contextWithoutState } = workflowRuntimeData.context;

    return {
      context: {
        ...contextWithoutState,
        collectionFlow: {
          ...collectionFlow,
          state: computedCollectionFlowState,
        },
      },
      config: workflowRuntimeData.config,
    };
  }

  removePluginsOutput({ context, plugins }: { context: DefaultContextSchema; plugins: string[] }) {
    const pluginsOutput = structuredClone(context.pluginsOutput || {});

    plugins.forEach(pluginName => {
      delete pluginsOutput[pluginName as keyof typeof pluginsOutput];
    });

    return pluginsOutput;
  }
}
