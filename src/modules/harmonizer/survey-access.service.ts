import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { OrgRole, type Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt-payload.interface.js';

/** Organization roles that may create and edit harmonizer surveys. */
export const SURVEY_EDITOR_ROLES: OrgRole[] = [OrgRole.ADMIN, OrgRole.EDITOR];

/** Organization roles that may delete a whole survey. Deleting one of its editions is editing it. */
export const SURVEY_DELETER_ROLES: OrgRole[] = [OrgRole.ADMIN];

/**
 * Who may change a harmonizer survey and everything under it (SDI-91): the sysadmin, or an ADMIN/EDITOR of the
 * organization that owns it. Deleting the whole survey is left to the sysadmin and the ADMINs of that organization.
 *
 * Reading (survey data, codebooks, mappings, harmonized views and downloads) is limited to the sysadmin and members of
 * the owning organization.
 *
 * A survey can have no organization: those created before ownership existed, and those whose organization was deleted.
 * Only the sysadmin reads, edits or deletes them.
 */
@Injectable()
export class SurveyAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async assertCanCreateIn(user: AuthenticatedUser, organizationId: string): Promise<void> {
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!organization) {
      throw new NotFoundException({ code: 'organization_not_found', message: 'Organization not found.' });
    }
    if (user.isSysadmin || (await this.hasRole(user.id, organizationId, SURVEY_EDITOR_ROLES))) return;
    throw new ForbiddenException({
      code: 'survey_org_role_required',
      message: 'Creating a survey requires the ADMIN or EDITOR role in its organization.',
    });
  }

  async assertCanEditSurvey(user: AuthenticatedUser, surveyId: string): Promise<void> {
    if (await this.hasSurveyRole(user, surveyId, SURVEY_EDITOR_ROLES)) return;
    throw new ForbiddenException({
      code: 'survey_not_editable',
      message: 'Only the sysadmin or an ADMIN/EDITOR of the survey organization can change it.',
    });
  }

  async assertCanDeleteSurvey(user: AuthenticatedUser, surveyId: string): Promise<void> {
    if (await this.hasSurveyRole(user, surveyId, SURVEY_DELETER_ROLES)) return;
    throw new ForbiddenException({
      code: 'survey_not_deletable',
      message: 'Only the sysadmin or an ADMIN of the survey organization can delete it.',
    });
  }

  /**
   * Giving an owner to a survey that has none: only the sysadmin, and never to move a survey from one organization to
   * another. Sending the organization the survey already has is not a change, so whoever edits it may send it back.
   */
  async assertCanAssignOrganization(
    user: AuthenticatedUser,
    surveyId: string,
    organizationId: string | null,
  ): Promise<void> {
    const survey = await this.prisma.harmonizerSurvey.findUnique({
      where: { id: surveyId },
      select: { organizationId: true },
    });
    if (!survey) throw surveyNotFound();
    if (survey.organizationId === organizationId) return;
    if (!user.isSysadmin) {
      throw new ForbiddenException({
        code: 'survey_organization_sysadmin_only',
        message: 'Only the sysadmin can assign an organization to a survey.',
      });
    }
    if (survey.organizationId !== null || organizationId === null) throw surveyOrganizationAlreadySet();
    const organization = await this.prisma.organization.findUnique({
      where: { id: organizationId },
      select: { id: true },
    });
    if (!organization) {
      throw new NotFoundException({ code: 'organization_not_found', message: 'Organization not found.' });
    }
  }

  async assertCanEditDataset(user: AuthenticatedUser, datasetId: string): Promise<void> {
    const dataset = await this.prisma.harmonizerDataset.findUnique({
      where: { id: datasetId },
      select: { surveyId: true },
    });
    if (!dataset) {
      throw new NotFoundException({ code: 'harmonizer_dataset_not_found', message: 'Dataset not found.' });
    }
    await this.assertCanEditSurvey(user, dataset.surveyId);
  }

  async assertCanEditCodebook(user: AuthenticatedUser, codebookId: string): Promise<void> {
    const codebook = await this.prisma.harmonizerCodebook.findUnique({
      where: { id: codebookId },
      select: { surveyId: true },
    });
    if (!codebook) {
      throw new NotFoundException({ code: 'codebook_not_found', message: 'Codebook not found.' });
    }
    await this.assertCanEditSurvey(user, codebook.surveyId);
  }

  /** Prisma filter for the surveys this user may read. */
  readableWhere(user: AuthenticatedUser): Prisma.HarmonizerSurveyWhereInput {
    if (user.isSysadmin) return {};
    return { organization: { members: { some: { userId: user.id } } } };
  }

  async assertCanReadSurvey(user: AuthenticatedUser, surveyId: string): Promise<void> {
    const readable = await this.prisma.harmonizerSurvey.count({
      where: { AND: [{ id: surveyId }, this.readableWhere(user)] },
    });
    // 404, not 403: a survey of another organization must not reveal that it exists.
    if (readable === 0) throw surveyNotFound();
  }

  async assertCanReadDataset(user: AuthenticatedUser, datasetId: string): Promise<void> {
    const dataset = await this.prisma.harmonizerDataset.findUnique({
      where: { id: datasetId },
      select: { surveyId: true },
    });
    if (!dataset) {
      throw new NotFoundException({ code: 'harmonizer_dataset_not_found', message: 'Dataset not found.' });
    }
    await this.assertCanReadSurvey(user, dataset.surveyId);
  }

  /**
   * Saving a harmonized view in a dataset takes it out of the survey's organization, so reading it is not enough: it
   * takes a role that edits the survey. The role on the dataset is checked by its own route.
   */
  async assertCanSaveSurveyView(user: AuthenticatedUser, surveyId: string): Promise<void> {
    await this.assertCanReadSurvey(user, surveyId);
    if (await this.hasSurveyRole(user, surveyId, SURVEY_EDITOR_ROLES)) return;
    throw new ForbiddenException({
      code: 'survey_view_role_required',
      message: 'Saving a view of this survey requires the ADMIN or EDITOR role in its organization.',
    });
  }

  async assertCanSaveDatasetView(user: AuthenticatedUser, datasetId: string): Promise<void> {
    const dataset = await this.prisma.harmonizerDataset.findUnique({
      where: { id: datasetId },
      select: { surveyId: true },
    });
    if (!dataset) {
      throw new NotFoundException({ code: 'harmonizer_dataset_not_found', message: 'Dataset not found.' });
    }
    await this.assertCanSaveSurveyView(user, dataset.surveyId);
  }

  async assertCanReadCodebook(user: AuthenticatedUser, codebookId: string): Promise<void> {
    const codebook = await this.prisma.harmonizerCodebook.findUnique({
      where: { id: codebookId },
      select: { surveyId: true },
    });
    if (!codebook) {
      throw new NotFoundException({ code: 'codebook_not_found', message: 'Codebook not found.' });
    }
    await this.assertCanReadSurvey(user, codebook.surveyId);
  }

  /** Whether the user is the sysadmin or has one of `roles` in the organization that owns the survey. */
  private async hasSurveyRole(user: AuthenticatedUser, surveyId: string, roles: OrgRole[]): Promise<boolean> {
    const survey = await this.prisma.harmonizerSurvey.findUnique({
      where: { id: surveyId },
      select: { organizationId: true },
    });
    if (!survey) throw surveyNotFound();
    if (user.isSysadmin) return true;
    return survey.organizationId !== null && (await this.hasRole(user.id, survey.organizationId, roles));
  }

  private async hasRole(userId: string, organizationId: string, roles: OrgRole[]): Promise<boolean> {
    const membership = await this.prisma.organizationMember.findUnique({
      where: { userId_organizationId: { userId, organizationId } },
      select: { role: true },
    });
    return membership !== null && roles.includes(membership.role);
  }
}

export function surveyOrganizationAlreadySet(): ConflictException {
  return new ConflictException({
    code: 'survey_organization_already_set',
    message: 'The survey already belongs to an organization, and it cannot be changed.',
  });
}

function surveyNotFound(): NotFoundException {
  return new NotFoundException({ code: 'survey_not_found', message: 'Survey not found.' });
}
