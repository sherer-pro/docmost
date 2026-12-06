import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { SsoService } from './sso.service';
import { isEnforcementReadyProvider } from './sso-provider.util';

jest.mock('@docmost/db/membership-invariant', () => ({
  executeMembershipTx: (db, _workspaceId, mutate) =>
    db.transaction().execute(mutate),
  getAffectedAdminSpaceIds: jest.fn().mockResolvedValue([]),
  assertSpaceAdminsRemain: jest.fn(),
}));

describe('SsoService security helpers', () => {
  const appSecret = 'very-strong-app-secret-for-sso-tests';

  const createService = (
    db: any = {},
    overrides: {
      userRepo?: unknown;
      assuranceService?: unknown;
      tokenService?: unknown;
      endpointPolicy?: unknown;
    } = {},
  ) =>
    new SsoService(
      db,
      (overrides.userRepo ?? {}) as any,
      {} as any,
      {} as any,
      {
        getAppSecret: () => appSecret,
        isDevelopment: () => false,
        getSsoAllowedEndpoints: () => '',
      } as any,
      { getUrl: () => 'https://docs.example.com' } as any,
      (overrides.endpointPolicy ?? { assertAllowed: jest.fn() }) as any,
      {} as any,
      (overrides.assuranceService ?? {}) as any,
      (overrides.tokenService ?? {}) as any,
      { notify: jest.fn() } as any,
    );

  it.each([
    {},
    { groups: null },
    { groups: ['admins', {}] },
    { groups: [], hasgroups: true },
    { groups: [], _claim_names: { groups: 'src1' } },
  ])(
    'does not use missing or partial group claims as a revocation snapshot',
    (claim) => {
      expect(createService()['extractGroups'](claim)).toEqual({
        provided: false,
        groups: [],
      });
    },
  );

  it('accepts an explicit empty group snapshot', () => {
    expect(createService()['extractGroups']({ groups: [] })).toEqual({
      provided: true,
      groups: [],
    });
  });

  it('requires an endpoint-policy-approved alternative provider for enforced SSO', async () => {
    const provider = {
      type: 'oidc',
      oidcIssuer: 'https://blocked.example.com',
      oidcClientId: 'client-id',
      oidcClientSecret: 'encrypted-secret',
      verifiedAt: new Date(),
      lastSuccessfulLoginAt: new Date(),
    } as any;
    const endpointPolicy = {
      assertAllowed: jest
        .fn()
        .mockRejectedValue(new Error('Endpoint is not allowed')),
    };
    const service = createService({}, { endpointPolicy });

    await expect(
      (service as any).hasAllowedEnforcementReadyProvider([provider]),
    ).resolves.toBe(false);
  });

  it('protects enforced SSO when a provider update invalidates verification', async () => {
    const current = {
      id: 'provider-id',
      workspaceId: 'workspace-id',
      type: 'oidc',
      name: 'Provider',
      isEnabled: true,
      oidcIssuer: 'https://idp.example.com',
      oidcClientId: 'client-id',
      oidcClientSecret: 'encrypted-secret',
      verifiedAt: new Date(),
      lastSuccessfulLoginAt: new Date(),
    } as any;
    const updateQuery: any = {
      set: jest.fn(() => updateQuery),
      where: jest.fn(() => updateQuery),
      returningAll: jest.fn(() => updateQuery),
      executeTakeFirstOrThrow: jest.fn().mockResolvedValue({
        ...current,
        oidcIssuer: 'https://new-idp.example.com',
        verifiedAt: null,
      }),
    };
    const trx = { updateTable: jest.fn(() => updateQuery) };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (transaction: any) => unknown) => callback(trx),
      })),
    };
    const service = createService(db);
    jest
      .spyOn(service as any, 'requireProvider')
      .mockResolvedValue(current);
    const availabilityCheck = jest
      .spyOn(service as any, 'assertSsoWillRemainAvailable')
      .mockResolvedValue(undefined);

    await service.updateProvider(
      {
        providerId: current.id,
        oidcIssuer: 'https://new-idp.example.com',
      },
      current.workspaceId,
    );

    expect(availabilityCheck).toHaveBeenCalledWith(
      current.workspaceId,
      current.id,
      trx,
    );
    expect(updateQuery.set).toHaveBeenCalledWith(
      expect.objectContaining({
        verifiedAt: null,
        lastSuccessfulLoginAt: null,
        lastErrorCode: null,
      }),
    );
  });

  it('does not expose an enabled provider before its configuration is verified', async () => {
    const service = createService();
    jest.spyOn(service as any, 'requireProvider').mockResolvedValue({
      id: 'provider-id',
      workspaceId: 'workspace-id',
      type: 'oidc',
      isEnabled: true,
      verifiedAt: null,
    });

    await expect(
      (service as any).requireEnabledProvider(
        'provider-id',
        'workspace-id',
        'oidc',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('preserves successful verification when a later connectivity test fails', async () => {
    const set = jest.fn();
    const updateQuery: any = {
      set: jest.fn((value: unknown) => {
        set(value);
        return updateQuery;
      }),
      where: jest.fn(() => updateQuery),
      execute: jest.fn(),
    };
    const service = createService({
      updateTable: jest.fn(() => updateQuery),
    });
    const provider = {
      id: 'provider-id',
      workspaceId: 'workspace-id',
      type: 'oidc',
      oidcIssuer: 'https://idp.example.com',
      oidcClientId: 'client-id',
      oidcClientSecret: 'enc:v1:secret',
      verifiedAt: new Date(),
    } as any;
    jest.spyOn(service as any, 'requireProvider').mockResolvedValue(provider);
    jest
      .spyOn(service as any, 'testOidcProvider')
      .mockRejectedValue(new Error('connection timeout'));

    await expect(
      service.testProvider(provider.id, { id: provider.workspaceId } as any),
    ).rejects.toBeInstanceOf(BadRequestException);

    expect(set).toHaveBeenCalledWith({
      lastErrorCode: 'connection_timeout',
    });
    expect(set).not.toHaveBeenCalledWith(
      expect.objectContaining({ verifiedAt: null }),
    );
  });

  it('records a login only for the verified configuration that authenticated it', async () => {
    const where = jest.fn();
    const set = jest.fn();
    const query: any = {
      set: jest.fn((value: unknown) => {
        set(value);
        return query;
      }),
      where: jest.fn((...args: unknown[]) => {
        where(...args);
        return query;
      }),
      returning: jest.fn(() => query),
      executeTakeFirst: jest.fn().mockResolvedValue({ id: 'provider-id' }),
    };
    const service = createService({ updateTable: jest.fn(() => query) });
    const updatedAt = new Date();

    await (service as any).recordSuccessfulLogin({
      id: 'provider-id',
      workspaceId: 'workspace-id',
      updatedAt,
    });

    expect(where).toHaveBeenCalledWith('updatedAt', '=', updatedAt);
    expect(where).toHaveBeenCalledWith('verifiedAt', 'is not', null);
    expect(set).not.toHaveBeenCalledWith(
      expect.objectContaining({ verifiedAt: expect.anything() }),
    );
  });

  it('encrypts provider secrets and redacts them from responses', () => {
    const service = createService();
    const encrypted = (service as any).encryptSecret('client-secret');

    expect(encrypted).not.toContain('client-secret');
    expect((service as any).decryptSecret(encrypted)).toBe('client-secret');
    expect(
      (service as any).sanitizeProvider({
        oidcClientSecret: encrypted,
        ldapBindPassword: encrypted,
      }),
    ).toMatchObject({
      oidcClientSecret: '********',
      ldapBindPassword: '********',
    });
  });

  it('does not allow an unverified OIDC email to create a new link', async () => {
    const service = createService();
    const client = {
      userinfo: jest.fn().mockRejectedValue(new Error('not available')),
    };
    const tokenSet = {
      access_token: 'access-token',
      claims: () => ({
        sub: 'external-user',
        email: 'user@example.com',
        email_verified: false,
      }),
    };

    const identity = await (service as any).identityFromOidc(client, tokenSet);

    expect(identity.emailVerified).toBe(false);
    expect(() =>
      (service as any).assertEmailVerifiedForLinking(identity),
    ).toThrow(UnauthorizedException);
  });

  it('keeps email verification bound to the claim source', async () => {
    const service = createService();
    const client = {
      userinfo: jest.fn().mockResolvedValue({
        sub: 'external-user',
        email: 'other@example.com',
        email_verified: true,
      }),
    };
    const tokenSet = {
      access_token: 'access-token',
      claims: () => ({
        sub: 'external-user',
        email: 'user@example.com',
        email_verified: false,
      }),
    };

    const identity = await (service as any).identityFromOidc(client, tokenSet);

    expect(identity).toMatchObject({
      email: 'user@example.com',
      emailVerified: false,
    });
  });

  it('escapes every RFC4515 special character in LDAP usernames', () => {
    const service = createService();

    expect((service as any).escapeLdapFilterValue('a*(b)\\\0')).toBe(
      'a\\2a\\28b\\29\\5c\\00',
    );
  });

  it('requires an LDAP username placeholder before enabling a provider', () => {
    const service = createService();

    expect(() =>
      (service as any).validateProviderConfiguration({
        type: 'ldap',
        ldapUrl: 'ldaps://directory.example.com',
        ldapBindDn: 'cn=service,dc=example,dc=com',
        ldapBindPassword: 'encrypted',
        ldapBaseDn: 'dc=example,dc=com',
        ldapUserSearchFilter: '(mail=user@example.com)',
      }),
    ).toThrow(BadRequestException);
  });

  it('does not treat a truncated group list as an authoritative snapshot', () => {
    const service = createService();
    const externalGroups = Array.from({ length: 101 }, (_, index) => ({
      id: `group-${String(index).padStart(3, '0')}`,
      name: `Group ${index}`,
    }));

    const snapshot = (service as any).prepareGroupSyncSnapshot(externalGroups);

    expect(snapshot.groups).toHaveLength(100);
    expect(snapshot.completeSnapshot).toBe(false);
    expect(snapshot.groups[0].id).toBe('group-000');
  });

  it('enforces workspace email domains for just-in-time signup', () => {
    const service = createService();

    expect(() =>
      (service as any).assertSignupDomainAllowed('user@other.example', {
        emailDomains: ['example.com'],
      }),
    ).toThrow(ForbiddenException);
  });

  it('binds SAML request lookup to the matching login state', async () => {
    const where = jest.fn();
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn((...args: any[]) => {
        where(...args);
        return query;
      }),
      executeTakeFirst: jest.fn().mockResolvedValue({
        requestValue: 'request-value',
      }),
    };
    const db = {
      selectFrom: jest.fn(() => query),
    };
    const service = createService(db);
    const cache = (service as any).createSamlCacheProvider(
      'provider-id',
      'state-hash',
    );

    await expect(cache.getAsync('request-id')).resolves.toBe('request-value');
    expect(where).toHaveBeenCalledWith('stateHash', '=', 'state-hash');
    expect(where).toHaveBeenCalledWith('requestId', '=', 'request-id');
  });

  it('claims a login state with one atomic conditional update', async () => {
    const where = jest.fn();
    const query: any = {
      set: jest.fn(() => query),
      where: jest.fn((...args: any[]) => {
        where(...args);
        return query;
      }),
      returningAll: jest.fn(() => query),
      executeTakeFirst: jest.fn().mockResolvedValue({ id: 'state-id' }),
    };
    const db = {
      updateTable: jest.fn(() => query),
    };
    const service = createService(db);

    await expect(
      (service as any).claimLoginState(
        'raw-state',
        'provider-id',
        'workspace-id',
      ),
    ).resolves.toMatchObject({ id: 'state-id' });

    expect(db.updateTable).toHaveBeenCalledWith('ssoLoginStates');
    expect(where).toHaveBeenCalledWith('consumedAt', 'is', null);
    expect(query.returningAll).toHaveBeenCalledTimes(1);
  });

  it('rejects a consumed or missing login state', async () => {
    const query: any = {
      set: jest.fn(() => query),
      where: jest.fn(() => query),
      returningAll: jest.fn(() => query),
      executeTakeFirst: jest.fn().mockResolvedValue(undefined),
    };
    const service = createService({ updateTable: jest.fn(() => query) });

    await expect(
      (service as any).claimLoginState(
        'replayed-state',
        'provider-id',
        'workspace-id',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('returns a safe authentication error for an invalid OIDC callback', async () => {
    const service = createService();
    const provider = {
      id: 'provider-id',
      workspaceId: 'workspace-id',
      type: 'oidc',
    } as any;
    jest.spyOn(service as any, 'claimLoginState').mockResolvedValue({
      codeVerifier: (service as any).encryptSecret('code-verifier'),
      nonce: 'nonce',
      purpose: 'login',
    });
    jest.spyOn(service as any, 'requireEnabledProvider').mockResolvedValue(provider);
    jest.spyOn(service as any, 'createOidcClient').mockResolvedValue({
      callback: jest.fn().mockRejectedValue(new Error('raw provider error')),
    });

    await expect(
      service.completeOidcLogin(
        provider.id,
        { id: provider.workspaceId } as any,
        'https://docs.example.com',
        { state: 'state', code: 'invalid-code' },
        undefined,
        { value: 'state', enforced: true },
      ),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid OIDC response',
    });
  });

  it('refuses an OIDC callback that the initiating browser cannot prove', async () => {
    const service = createService();
    const provider = {
      id: 'provider-id',
      workspaceId: 'workspace-id',
      type: 'oidc',
    } as any;
    const claimLoginState = jest
      .spyOn(service as any, 'claimLoginState')
      .mockResolvedValue({ purpose: 'login' });

    for (const binding of [
      { value: undefined, enforced: true },
      { value: 'a-different-state', enforced: true },
    ]) {
      await expect(
        service.completeOidcLogin(
          provider.id,
          { id: provider.workspaceId } as any,
          'https://docs.example.com',
          { state: 'state', code: 'code' },
          undefined,
          binding,
        ),
      ).rejects.toMatchObject({
        status: 401,
        message: 'SSO login was not started in this browser',
      });
    }

    // The state must not be consumed by a request that never owned it.
    expect(claimLoginState).not.toHaveBeenCalled();
  });

  it('refuses a SAML callback whose RelayState was issued to another browser', async () => {
    const service = createService();
    const provider = {
      id: 'provider-id',
      workspaceId: 'workspace-id',
      type: 'saml',
    } as any;
    const claimLoginState = jest.spyOn(service as any, 'claimLoginState');

    await expect(
      service.completeSamlLogin(
        provider.id,
        { id: provider.workspaceId } as any,
        'https://docs.example.com',
        { RelayState: 'state', SAMLResponse: 'response' },
        undefined,
        { value: 'another-state', enforced: true },
      ),
    ).rejects.toMatchObject({
      status: 401,
      message: 'SSO login was not started in this browser',
    });
    expect(claimLoginState).not.toHaveBeenCalled();
  });

  it('returns a safe authentication error for an invalid SAML response', async () => {
    const service = createService();
    const provider = {
      id: 'provider-id',
      workspaceId: 'workspace-id',
      type: 'saml',
    } as any;
    jest.spyOn(service as any, 'claimLoginState').mockResolvedValue({
      stateHash: 'state-hash',
      purpose: 'login',
    });
    jest.spyOn(service as any, 'requireEnabledProvider').mockResolvedValue(provider);
    jest.spyOn(service as any, 'createSamlClient').mockReturnValue({
      validatePostResponseAsync: jest
        .fn()
        .mockRejectedValue(new Error('raw provider error')),
    });

    await expect(
      service.completeSamlLogin(
        provider.id,
        { id: provider.workspaceId } as any,
        'https://docs.example.com',
        { RelayState: 'state', SAMLResponse: 'unsigned-response' },
        undefined,
        { value: 'state', enforced: true },
      ),
    ).rejects.toMatchObject({
      status: 401,
      message: 'Invalid SAML response',
    });
  });

  it('rejects a signed SAML response sent to another destination', () => {
    const service = createService();
    const profile = {
      getSamlResponseXml: () => `
        <samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"
          Destination="https://attacker.example.com/callback">
          <saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">
            <saml:Subject>
              <saml:SubjectConfirmation>
                <saml:SubjectConfirmationData Recipient="https://docs.example.com/api/sso/saml/provider-id/callback" />
              </saml:SubjectConfirmation>
            </saml:Subject>
          </saml:Assertion>
        </samlp:Response>`,
    };

    expect(() =>
      (service as any).assertSamlResponseTarget(
        profile,
        'https://docs.example.com/api/sso/saml/provider-id/callback',
      ),
    ).toThrow(UnauthorizedException);
  });

  it('rejects a signed SAML assertion intended for another recipient', () => {
    const service = createService();
    const callbackUrl =
      'https://docs.example.com/api/sso/saml/provider-id/callback';
    const profile = {
      getSamlResponseXml: () => `
        <samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"
          Destination="${callbackUrl}">
          <saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">
            <saml:Subject>
              <saml:SubjectConfirmation>
                <saml:SubjectConfirmationData Recipient="https://attacker.example.com/callback" />
              </saml:SubjectConfirmation>
            </saml:Subject>
          </saml:Assertion>
        </samlp:Response>`,
    };

    expect(() =>
      (service as any).assertSamlResponseTarget(profile, callbackUrl),
    ).toThrow(UnauthorizedException);
  });

  it('accepts exact SAML destination and recipient values', () => {
    const service = createService();
    const callbackUrl =
      'https://docs.example.com/api/sso/saml/provider-id/callback';
    const profile = {
      getSamlResponseXml: () => `
        <samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"
          Destination="${callbackUrl}">
          <saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">
            <saml:Subject>
              <saml:SubjectConfirmation>
                <saml:SubjectConfirmationData Recipient="${callbackUrl}" />
              </saml:SubjectConfirmation>
            </saml:Subject>
          </saml:Assertion>
        </samlp:Response>`,
    };

    expect(() =>
      (service as any).assertSamlResponseTarget(profile, callbackUrl),
    ).not.toThrow();
  });

  it('rejects a wrong SAML target before creating login side effects', async () => {
    const service = createService();
    const provider = {
      id: 'provider-id',
      workspaceId: 'workspace-id',
      type: 'saml',
    } as any;
    const profile = {
      getSamlResponseXml: () => `
        <samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol"
          Destination="https://attacker.example.com/callback">
          <saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">
            <saml:Subject>
              <saml:SubjectConfirmation>
                <saml:SubjectConfirmationData Recipient="https://attacker.example.com/callback" />
              </saml:SubjectConfirmation>
            </saml:Subject>
          </saml:Assertion>
        </samlp:Response>`,
    } as any;
    jest.spyOn(service as any, 'claimLoginState').mockResolvedValue({
      stateHash: 'state-hash',
      purpose: 'login',
    });
    jest.spyOn(service as any, 'requireEnabledProvider').mockResolvedValue(provider);
    jest.spyOn(service as any, 'createSamlClient').mockReturnValue({
      validatePostResponseAsync: jest.fn().mockResolvedValue({
        profile,
        loggedOut: false,
      }),
    });
    const finishLogin = jest.spyOn(service as any, 'finishLogin');

    await expect(
      service.completeSamlLogin(
        provider.id,
        { id: provider.workspaceId } as any,
        'https://docs.example.com',
        { RelayState: 'state', SAMLResponse: 'signed-response' },
        undefined,
        { value: 'state', enforced: true },
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(finishLogin).not.toHaveBeenCalled();
  });

  it('keeps SAML audience, time and request-correlation validation enabled', () => {
    const service = createService();
    const callbackUrl =
      'https://docs.example.com/api/sso/saml/provider-id/callback';
    const saml = (service as any).createSamlClient(
      {
        id: 'provider-id',
        samlUrl: 'https://idp.example.com/saml',
        samlCertificate: 'test-certificate',
      },
      'https://docs.example.com',
      {},
    );
    const expectedAudience =
      'https://docs.example.com/api/sso/saml/provider-id/login';

    expect(saml.options).toMatchObject({
      audience: expectedAudience,
      callbackUrl,
      wantAssertionsSigned: true,
      wantAuthnResponseSigned: true,
      validateInResponseTo: 'always',
    });
    expect(
      saml.checkAudienceValidityError(expectedAudience, [
        { Audience: [{ _: 'https://attacker.example.com/audience' }] },
      ]),
    ).toBeInstanceOf(Error);

    const now = Date.now();
    expect(
      saml.checkTimestampsValidityError(
        now,
        new Date(now + 60_000).toISOString(),
        new Date(now + 120_000).toISOString(),
      ),
    ).toBeInstanceOf(Error);
    expect(
      saml.checkTimestampsValidityError(
        now,
        new Date(now - 120_000).toISOString(),
        new Date(now - 60_000).toISOString(),
      ),
    ).toBeInstanceOf(Error);
  });

  it('rejects step-up when the external identity belongs to another user', async () => {
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      executeTakeFirst: jest.fn().mockResolvedValue({ userId: 'other-user' }),
    };
    const service = createService({ selectFrom: jest.fn(() => query) });

    await expect(
      (service as any).assertStepUpIdentity(
        { id: 'provider-1' },
        { id: 'workspace-1' },
        {
          providerUserId: 'external-1',
          email: 'user@example.com',
          emailVerified: true,
        },
        'expected-user',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('accepts an unlinked verified identity only for the same user', async () => {
    const query: any = {
      select: jest.fn(() => query),
      where: jest.fn(() => query),
      executeTakeFirst: jest.fn().mockResolvedValue(undefined),
    };
    const expectedUser = {
      id: 'expected-user',
      deletedAt: null,
      deactivatedAt: null,
    };
    const service = createService(
      { selectFrom: jest.fn(() => query) },
      {
        userRepo: {
          findByEmail: jest.fn().mockResolvedValue(expectedUser),
        },
      },
    );

    await expect(
      (service as any).assertStepUpIdentity(
        { id: 'provider-1' },
        { id: 'workspace-1' },
        {
          providerUserId: 'external-1',
          email: 'user@example.com',
          emailVerified: true,
        },
        'expected-user',
      ),
    ).resolves.toBe(expectedUser);
  });

  it('requires the current cookie session to match the step-up state', async () => {
    const service = createService({}, {
      tokenService: {
        verifyJwt: jest.fn().mockResolvedValue({
          sub: 'other-user',
          workspaceId: 'workspace-1',
          sessionId: 'session-1',
        }),
      },
    });

    await expect(
      (service as any).assertCurrentSessionBinding(
        { cookies: { authToken: 'access-token' } },
        'workspace-1',
        'expected-user',
        'session-1',
      ),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('accepts only safe relative return paths', () => {
    const service = createService();

    expect((service as any).safeReturnTo('/s/docs/page?tab=1')).toBe(
      '/s/docs/page?tab=1',
    );
    expect((service as any).safeReturnTo('https://evil.example')).toBe('/home');
    expect((service as any).safeReturnTo('//evil.example')).toBe('/home');
    expect((service as any).safeReturnTo('/safe\\evil')).toBe('/home');
    expect((service as any).safeReturnTo('/safe\r\nLocation: evil')).toBe(
      '/home',
    );
    expect((service as any).safeReturnTo('/%5c%5cevil.example')).toBe('/home');
    expect((service as any).safeReturnTo('/%2f%2fevil.example')).toBe('/home');
    expect((service as any).safeReturnTo('/safe%0d%0aLocation:evil')).toBe(
      '/home',
    );
    expect((service as any).safeReturnTo('/%')).toBe('/home');
  });

  it('transfers an SSO-owned group membership to another active provider', async () => {
    const deletedTables: string[] = [];
    const updatedIds: string[] = [];
    const createDeleteQuery = (table: string) => {
      const query: any = {
        where: jest.fn(() => query),
        execute: jest.fn(async () => {
          deletedTables.push(table);
        }),
      };
      return query;
    };
    const selectQuery: any = {
      innerJoin: jest.fn(() => selectQuery),
      select: jest.fn(() => selectQuery),
      where: jest.fn(() => selectQuery),
      orderBy: jest.fn(() => selectQuery),
      executeTakeFirst: jest.fn().mockResolvedValue({ id: 'successor-id' }),
    };
    const createUpdateQuery = () => {
      const query: any = {
        set: jest.fn(() => query),
        where: jest.fn((field: string, _operator: string, value: string) => {
          if (field === 'id') updatedIds.push(value);
          return query;
        }),
        execute: jest.fn(),
      };
      return query;
    };
    const trx = {
      deleteFrom: jest.fn((table: string) => createDeleteQuery(table)),
      selectFrom: jest.fn(() => selectQuery),
      updateTable: jest.fn(() => createUpdateQuery()),
    };
    const service = createService();

    await (service as any).releaseProviderGroupMembership(
      {
        id: 'membership-id',
        userId: 'user-id',
        groupId: 'group-id',
        ownsGroupMembership: true,
      },
      trx,
      'workspace-id',
    );

    expect(deletedTables).toEqual(['authProviderGroupMemberships']);
    expect(updatedIds).toContain('successor-id');
    expect(selectQuery.where).toHaveBeenCalledWith(
      'authProviders.isEnabled',
      '=',
      true,
    );
  });

  it('preserves a manual group membership when SSO tracking is removed', async () => {
    const deletedTables: string[] = [];
    const createDeleteQuery = (table: string) => {
      const query: any = {
        where: jest.fn(() => query),
        execute: jest.fn(async () => {
          deletedTables.push(table);
        }),
      };
      return query;
    };
    const trx = {
      deleteFrom: jest.fn((table: string) => createDeleteQuery(table)),
    };
    const service = createService();

    await (service as any).releaseProviderGroupMembership(
      {
        id: 'membership-id',
        userId: 'user-id',
        groupId: 'group-id',
        ownsGroupMembership: false,
      },
      trx,
      'workspace-id',
    );

    expect(deletedTables).toEqual(['authProviderGroupMemberships']);
  });

  it('never maps an external group that no administrator configured', async () => {
    const groupUserInserts: unknown[] = [];
    const trx: any = {
      selectFrom: jest.fn((table: string) => {
        const query: any = {
          select: jest.fn(() => query),
          selectAll: jest.fn(() => query),
          where: jest.fn(() => query),
          forShare: jest.fn(() => query),
          orderBy: jest.fn(() => query),
          executeTakeFirst: jest.fn(async () =>
            table === 'authProviders'
              ? { isEnabled: true, groupSync: true, deletedAt: null }
              : undefined,
          ),
          execute: jest.fn(async () => []),
        };
        return query;
      }),
      insertInto: jest.fn((table: string) => {
        const query: any = {
          values: jest.fn((value: unknown) => {
            groupUserInserts.push({ table, value });
            return query;
          }),
          onConflict: jest.fn(() => query),
          returning: jest.fn(() => query),
          returningAll: jest.fn(() => query),
          execute: jest.fn(),
          executeTakeFirst: jest.fn(),
        };
        return query;
      }),
      updateTable: jest.fn(() => {
        const query: any = {
          set: jest.fn(() => query),
          where: jest.fn(() => query),
          execute: jest.fn(),
        };
        return query;
      }),
      deleteFrom: jest.fn(() => {
        const query: any = {
          where: jest.fn(() => query),
          execute: jest.fn(),
        };
        return query;
      }),
    };
    const db: any = {
      transaction: () => ({
        execute: (callback: (t: unknown) => unknown) => callback(trx),
      }),
    };
    const service = createService(db);

    await (service as any).syncGroups(
      { id: 'provider-1', workspaceId: 'workspace-1', groupSync: true },
      { id: 'user-1' },
      [{ id: 'Admins', name: 'Admins' }],
    );

    // No mapping exists, so no group is created and no membership is granted.
    expect(groupUserInserts).toHaveLength(0);
    expect(trx.insertInto).not.toHaveBeenCalledWith('groups');
  });

  it('revokes memberships immediately when an external group mapping changes', async () => {
    const mapping = {
      id: 'mapping-id',
      authProviderId: 'provider-id',
      externalGroupId: 'old-external-group',
      groupId: 'group-id',
    };
    const selectQuery: any = {
      select: jest.fn(() => selectQuery),
      where: jest.fn(() => selectQuery),
      executeTakeFirst: jest.fn().mockResolvedValue(undefined),
    };
    const updateQuery: any = {
      set: jest.fn(() => updateQuery),
      where: jest.fn(() => updateQuery),
      returningAll: jest.fn(() => updateQuery),
      executeTakeFirstOrThrow: jest.fn().mockResolvedValue({
        ...mapping,
        externalGroupId: 'new-external-group',
      }),
    };
    const trx = {
      selectFrom: jest.fn(() => selectQuery),
      updateTable: jest.fn(() => updateQuery),
    };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (transaction: any) => unknown) => callback(trx),
      })),
    };
    const service = createService(db);
    jest
      .spyOn(service as any, 'requireGroupMapping')
      .mockResolvedValue(mapping);
    const release = jest
      .spyOn(service as any, 'releaseMappedGroupMemberships')
      .mockResolvedValue(undefined);

    await service.updateGroupMapping(
      {
        mappingId: mapping.id,
        externalGroupId: 'new-external-group',
      },
      'workspace-id',
    );

    expect(release).toHaveBeenCalledWith(mapping, 'workspace-id', trx);
  });

  it('rejects a duplicate external group during mapping update', async () => {
    const mapping = {
      id: 'mapping-id',
      authProviderId: 'provider-id',
      externalGroupId: 'old-external-group',
      groupId: 'group-id',
    };
    const selectQuery: any = {
      select: jest.fn(() => selectQuery),
      where: jest.fn(() => selectQuery),
      executeTakeFirst: jest.fn().mockResolvedValue({ id: 'duplicate-id' }),
    };
    const trx = {
      selectFrom: jest.fn(() => selectQuery),
    };
    const db = {
      transaction: jest.fn(() => ({
        execute: (callback: (transaction: any) => unknown) => callback(trx),
      })),
    };
    const service = createService(db);
    jest
      .spyOn(service as any, 'requireGroupMapping')
      .mockResolvedValue(mapping);

    await expect(
      service.updateGroupMapping(
        {
          mappingId: mapping.id,
          externalGroupId: 'existing-external-group',
        },
        'workspace-id',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('requires verification and a real login before SSO can be enforced', () => {
    const base = {
      type: 'oidc' as const,
      oidcIssuer: 'https://idp.example.com',
      oidcClientId: 'client',
      oidcClientSecret: 'enc:v1:secret',
    };

    expect(
      isEnforcementReadyProvider({
        ...base,
        verifiedAt: null,
        lastSuccessfulLoginAt: null,
      } as any),
    ).toBe(false);
    expect(
      isEnforcementReadyProvider({
        ...base,
        verifiedAt: new Date(),
        lastSuccessfulLoginAt: null,
      } as any),
    ).toBe(false);
    expect(
      isEnforcementReadyProvider({
        ...base,
        verifiedAt: new Date(),
        lastSuccessfulLoginAt: new Date(),
      } as any),
    ).toBe(true);
  });

  it('rejects a base64-invalid SAML signing certificate', () => {
    const service = createService();

    expect(() =>
      (service as any).validateSamlCertificate(
        [
          '-----BEGIN CERTIFICATE-----',
          'not base64!!!',
          '-----END CERTIFICATE-----',
        ].join('\n'),
      ),
    ).toThrow(BadRequestException);
  });

  it('rejects long base64 text that is not an X.509 certificate', () => {
    const service = createService();

    expect(() =>
      (service as any).validateSamlCertificate('A'.repeat(256)),
    ).toThrow(BadRequestException);
  });

  it('fails a SAML provider test when its endpoint is unavailable', async () => {
    const service = createService();
    jest
      .spyOn(service as any, 'validateSamlCertificate')
      .mockImplementation(() => undefined);
    jest
      .spyOn(service as any, 'fetchAllowedEndpoint')
      .mockResolvedValue(new Response('', { status: 503 }));

    await expect(
      (service as any).testSamlProvider({
        samlCertificate: 'test-certificate',
        samlUrl: 'https://idp.example.com/saml',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects OIDC discovery metadata with a different issuer', async () => {
    const endpointPolicy = { assertAllowed: jest.fn().mockResolvedValue({}) };
    const service = createService({}, { endpointPolicy });
    jest
      .spyOn(service as any, 'fetchAllowedEndpoint')
      .mockResolvedValue(
        new Response(
          JSON.stringify({ issuer: 'https://attacker.example.com' }),
          { status: 200 },
        ),
      );

    await expect(
      (service as any).discoverOidcIssuer({
        oidcIssuer: 'https://idp.example.com',
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('fails closed when the OIDC JWKS endpoint is unavailable', async () => {
    const service = createService();
    jest.spyOn(service as any, 'discoverOidcIssuer').mockResolvedValue({
      metadata: {
        jwks_uri: 'https://idp.example.com/jwks',
        authorization_endpoint: 'https://idp.example.com/authorize',
        token_endpoint: 'https://idp.example.com/token',
      },
    });
    jest
      .spyOn(service as any, 'fetchAllowedEndpoint')
      .mockRejectedValue(new BadRequestException('OIDC JWKS endpoint is unavailable'));
    const clientFactory = jest.spyOn(
      service as any,
      'createOidcClientFromIssuer',
    );

    await expect(
      (service as any).testOidcProvider(
        { id: 'provider-id' },
        { id: 'workspace-id' },
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(clientFactory).not.toHaveBeenCalled();
  });
});
