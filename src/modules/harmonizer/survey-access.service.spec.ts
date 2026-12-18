import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import type { OrgRole } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../auth/jwt-payload.interface.js';
import { SurveyAccessService } from './survey-access.service.js';

const ORG = 'org-1';
const user = (isSysadmin = false): AuthenticatedUser => ({
  id: 'user-1',
  email: 'u@example.org',
  fullName: 'U',
  isSysadmin,
  tokenVersion: 0,
  mustChangePassword: false,
});

function makeService(opts: { surveyOrg?: string | null; role?: OrgRole | null; orgExists?: boolean }) {
  const prisma = {
    organization: { findUnique: vi.fn(async () => (opts.orgExists === false ? null : { id: ORG })) },
    harmonizerSurvey: {
      findUnique: vi.fn(async () =>
        opts.surveyOrg === undefined ? null : { organizationId: opts.surveyOrg },
      ),
    },
    harmonizerDataset: { findUnique: vi.fn(async () => ({ surveyId: 'survey-1' })) },
    harmonizerCodebook: { findUnique: vi.fn(async () => ({ surveyId: 'survey-1' })) },
    organizationMember: { findUnique: vi.fn(async () => (opts.role ? { role: opts.role } : null)) },
  };
  return new SurveyAccessService(prisma as unknown as PrismaService);
}

describe('SurveyAccessService (SDI-91)', () => {
  it('lets ADMIN and EDITOR members create surveys in their organization', async () => {
    await expect(makeService({ role: 'ADMIN' }).assertCanCreateIn(user(), ORG)).resolves.toBeUndefined();
    await expect(makeService({ role: 'EDITOR' }).assertCanCreateIn(user(), ORG)).resolves.toBeUndefined();
  });

  it('rejects plain members and users without an organization', async () => {
    await expect(makeService({ role: 'MEMBER' }).assertCanCreateIn(user(), ORG)).rejects.toThrow(ForbiddenException);
    await expect(makeService({ role: null }).assertCanCreateIn(user(), ORG)).rejects.toThrow(ForbiddenException);
  });

  it('returns 404 for an unknown organization', async () => {
    await expect(makeService({ orgExists: false }).assertCanCreateIn(user(true), ORG)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('lets editors of the owning organization change a survey, and nobody else', async () => {
    await expect(makeService({ surveyOrg: ORG, role: 'EDITOR' }).assertCanEditSurvey(user(), 's')).resolves.toBeUndefined();
    await expect(makeService({ surveyOrg: ORG, role: 'MEMBER' }).assertCanEditSurvey(user(), 's')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(makeService({ surveyOrg: ORG, role: null }).assertCanEditSurvey(user(), 's')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('leaves surveys without an organization to the sysadmin only', async () => {
    await expect(makeService({ surveyOrg: null, role: 'ADMIN' }).assertCanEditSurvey(user(), 's')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(makeService({ surveyOrg: null }).assertCanEditSurvey(user(true), 's')).resolves.toBeUndefined();
  });

  it('lets only the admins of the owning organization and the sysadmin delete a survey', async () => {
    await expect(makeService({ surveyOrg: ORG, role: 'ADMIN' }).assertCanDeleteSurvey(user(), 's')).resolves.toBeUndefined();
    await expect(makeService({ surveyOrg: ORG }).assertCanDeleteSurvey(user(true), 's')).resolves.toBeUndefined();
    for (const role of ['EDITOR', 'MEMBER', null] as const) {
      await expect(
        makeService({ surveyOrg: ORG, role }).assertCanDeleteSurvey(user(), 's'),
      ).rejects.toMatchObject({ status: 403, response: { code: 'survey_not_deletable' } });
    }
  });

  it('leaves deleting a survey without an organization to the sysadmin', async () => {
    await expect(makeService({ surveyOrg: null, role: 'ADMIN' }).assertCanDeleteSurvey(user(), 's')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(makeService({ surveyOrg: null }).assertCanDeleteSurvey(user(true), 's')).resolves.toBeUndefined();
  });

  it('lets only the sysadmin give an organization to a survey that has none', async () => {
    await expect(
      makeService({ surveyOrg: null }).assertCanAssignOrganization(user(true), 's', ORG),
    ).resolves.toBeUndefined();
    await expect(
      makeService({ surveyOrg: null, role: 'ADMIN' }).assertCanAssignOrganization(user(), 's', ORG),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      makeService({ surveyOrg: null, orgExists: false }).assertCanAssignOrganization(user(true), 's', ORG),
    ).rejects.toThrow(NotFoundException);
  });

  it('never moves a survey to another organization nor leaves it without one', async () => {
    for (const target of ['org-2', null]) {
      await expect(
        makeService({ surveyOrg: ORG }).assertCanAssignOrganization(user(true), 's', target),
      ).rejects.toThrow(ConflictException);
      await expect(
        makeService({ surveyOrg: ORG, role: 'ADMIN' }).assertCanAssignOrganization(user(), 's', target),
      ).rejects.toThrow(ForbiddenException);
    }
  });

  it('accepts the organization the survey already has from whoever can edit it', async () => {
    await expect(
      makeService({ surveyOrg: ORG, role: 'EDITOR' }).assertCanAssignOrganization(user(), 's', ORG),
    ).resolves.toBeUndefined();
  });

  it('checks datasets and codebooks through their survey', async () => {
    await expect(makeService({ surveyOrg: ORG, role: null }).assertCanEditDataset(user(), 'd')).rejects.toThrow(
      ForbiddenException,
    );
    await expect(makeService({ surveyOrg: ORG, role: 'ADMIN' }).assertCanEditCodebook(user(), 'c')).resolves.toBeUndefined();
  });

  it('returns 404 for an unknown survey', async () => {
    await expect(makeService({}).assertCanEditSurvey(user(true), 'missing')).rejects.toThrow(NotFoundException);
    await expect(makeService({}).assertCanDeleteSurvey(user(true), 'missing')).rejects.toThrow(NotFoundException);
  });
});

describe('SurveyAccessService: reading surveys', () => {
  function readService(readableCount: number) {
    const count = vi.fn(async (_args: { where: unknown }) => readableCount);
    const prisma = {
      harmonizerSurvey: { count },
      harmonizerDataset: { findUnique: vi.fn(async () => ({ surveyId: 'survey-1' })) },
      harmonizerCodebook: { findUnique: vi.fn(async () => ({ surveyId: 'survey-1' })) },
    };
    return { service: new SurveyAccessService(prisma as unknown as PrismaService), count };
  }

  it('lets the sysadmin read every survey', () => {
    expect(readService(1).service.readableWhere(user(true))).toEqual({});
  });

  it('limits other users to the surveys of their organizations, so one without organization is not theirs', () => {
    expect(readService(1).service.readableWhere(user())).toEqual({
      organization: { members: { some: { userId: 'user-1' } } },
    });
  });

  it('returns 404 for a survey, dataset or codebook of another organization', async () => {
    const { service, count } = readService(0);
    await expect(service.assertCanReadSurvey(user(), 'survey-1')).rejects.toThrow(NotFoundException);
    await expect(service.assertCanReadDataset(user(), 'dataset-1')).rejects.toThrow(NotFoundException);
    await expect(service.assertCanReadCodebook(user(), 'codebook-1')).rejects.toThrow(NotFoundException);
    expect(count.mock.calls[0][0].where).toEqual({ AND: [{ id: 'survey-1' }, service.readableWhere(user())] });
  });

  it('saves a view elsewhere only for whoever edits the survey: 404 if they cannot see it, 403 if they only read it', async () => {
    function saveService(readable: number, role: OrgRole | null) {
      return new SurveyAccessService({
        harmonizerSurvey: {
          count: vi.fn(async () => readable),
          findUnique: vi.fn(async () => ({ organizationId: ORG })),
        },
        harmonizerDataset: {
          findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
            where.id === 'missing' ? null : { surveyId: 'survey-1' },
          ),
        },
        organizationMember: { findUnique: vi.fn(async () => (role ? { role } : null)) },
      } as unknown as PrismaService);
    }
    const attempts = (service: SurveyAccessService, as = user()) => [
      () => service.assertCanSaveSurveyView(as, 'survey-1'),
      () => service.assertCanSaveDatasetView(as, 'dataset-1'),
    ];
    for (const attempt of attempts(saveService(0, null))) {
      await expect(attempt()).rejects.toMatchObject({ status: 404, response: { code: 'survey_not_found' } });
    }
    for (const attempt of attempts(saveService(1, 'MEMBER'))) {
      await expect(attempt()).rejects.toMatchObject({ status: 403, response: { code: 'survey_view_role_required' } });
    }
    for (const attempt of [
      ...attempts(saveService(1, 'EDITOR')),
      ...attempts(saveService(1, 'ADMIN')),
      ...attempts(saveService(1, null), user(true)),
    ]) {
      await expect(attempt()).resolves.toBeUndefined();
    }
    await expect(saveService(1, 'ADMIN').assertCanSaveDatasetView(user(), 'missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('lets a member read the survey of their organization', async () => {
    await expect(readService(1).service.assertCanReadSurvey(user(), 'survey-1')).resolves.toBeUndefined();
  });
});
