import { AppLoggerService } from '@/common/app-logger/app-logger.service';
import { DefaultContextSchema } from '@ballerine/common';
import { WorkflowRuntimeData } from '@prisma/client';

export const logDocumentWithoutId = ({
  line,
  logger,
  workflowRuntimeData,
}: {
  line: `${string} ${number}`;
  logger: AppLoggerService;
  workflowRuntimeData: WorkflowRuntimeData;
}) => {
  workflowRuntimeData?.context?.documents?.forEach(
    (document: DefaultContextSchema['documents'][number]) => {
      if (document?.id) {
        return;
      }

      logger.error('Document without an ID was found', {
        line,
        workflowRuntimeDataId: workflowRuntimeData?.id,
        // @ts-expect-error - error from Prisma types fix
        workflowDefinitionId: workflowRuntimeData?.workflowDefinition?.id,
        // Ids of ours only: the entity's own id can be a product's id of a person, and the
        // document holds what was read from it.
        ballerineEntityId: workflowRuntimeData?.context?.entity?.ballerineEntityId,
        documentCategory: document?.category,
      });
    },
  );
};
