/** Saving one's own skill or template, shared by the API and the card of the conversation: it is born pending. */
import { userContentUploadSchema, type DesignKind, type UserContentUpload } from '@prdm/contracts';
import { USER_CONTENT_MAX_PER_PROJECT, type OrgRepositories } from '@prdm/db';
import { ConflictError, ValidationError } from '../errors.js';
import { checkedFiles, hasHiddenText } from './user-content.js';

export async function saveUserContent(repos: OrgRepositories, projectId: string, userId: string, upload: UserContentUpload) {
  const parsed = userContentUploadSchema.safeParse(upload);
  if (!parsed.success) throw new ValidationError('el nombre y cuándo usarla son una línea cada uno');
  const { type, name, when, files } = parsed.data;
  if (hasHiddenText(name) || hasHiddenText(when)) throw new ValidationError('el nombre o cuándo usarla tienen caracteres ocultos');
  const kinds: DesignKind[] = parsed.data.kinds.length > 0 ? parsed.data.kinds : ['web_prototype'];
  const stored = checkedFiles(type, files, kinds);
  return repos.userContent.save({ projectId, createdBy: userId, type, name, whenToUse: when, kinds, files: stored }).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith('a project keeps at most')) throw new ConflictError(`El proyecto ya guarda ${USER_CONTENT_MAX_PER_PROJECT} skills y plantillas propias.`);
    throw error;
  });
}
