import { faker } from "@faker-js/faker";
import { eq } from "drizzle-orm";
import { afterEach, expect, suite, test } from "vitest";
import { usersTable } from "~/src/drizzle/tables/users";
import type {
	ArgumentsAssociatedResourcesNotFoundExtensions,
	InvalidArgumentsExtensions,
	TalawaGraphQLFormattedError,
	UnauthenticatedExtensions,
	UnauthorizedActionOnArgumentsAssociatedResourcesExtensions,
} from "~/src/utilities/TalawaGraphQLError";
import { assertToBeNonNullish } from "../../../helpers";
import { server } from "../../../server";
import { mercuriusClient } from "../client";
import {
	Mutation_createFund,
	Mutation_createFundCampaign,
	Mutation_createOrganization,
	Mutation_createOrganizationMembership,
	Mutation_createUser,
	Mutation_deleteFund,
	Mutation_deleteFundCampaign,
	Mutation_deleteOrganization,
	Mutation_deleteOrganizationMembership,
	Mutation_deleteUser,
	Query_fundCampaign,
	Query_signIn,
} from "../documentNodes";

// Cleanup functions registered by each test, drained after every test to avoid shared state.
const cleanupFunctions: Array<() => Promise<void>> = [];

afterEach(async () => {
	while (cleanupFunctions.length > 0) {
		const cleanup = cleanupFunctions.pop();
		if (cleanup === undefined) {
			continue;
		}
		try {
			await cleanup();
		} catch (error) {
			console.error("Cleanup failed:", error);
		}
	}
});

// Helper function to get admin auth token
async function getAdminAuthToken(): Promise<string> {
	const adminSignInResult = await mercuriusClient.query(Query_signIn, {
		variables: {
			input: {
				emailAddress: server.envConfig.API_ADMINISTRATOR_USER_EMAIL_ADDRESS,
				password: server.envConfig.API_ADMINISTRATOR_USER_PASSWORD,
			},
		},
	});

	assertToBeNonNullish(adminSignInResult.data.signIn?.authenticationToken);
	return adminSignInResult.data.signIn.authenticationToken;
}

suite("Query field fundCampaign", () => {
	suite("results in a graphql error", () => {
		test("with 'unauthenticated' extensions code if client is not authenticated", async () => {
			const fundCampaignResult = await mercuriusClient.query(
				Query_fundCampaign,
				{
					variables: {
						input: {
							id: faker.string.uuid(),
						},
					},
				},
			);

			expect(fundCampaignResult.data.fundCampaign).toEqual(null);
			expect(fundCampaignResult.errors).toEqual(
				expect.arrayContaining<TalawaGraphQLFormattedError>([
					expect.objectContaining<TalawaGraphQLFormattedError>({
						extensions: expect.objectContaining<UnauthenticatedExtensions>({
							code: "unauthenticated",
						}),
						message: expect.any(String),
						path: ["fundCampaign"],
					}),
				]),
			);
		});

		test("with 'unauthenticated' extensions code if authenticated user doesn't exist in database", async () => {
			const regularUserResult = await createRegularUser();
			const { fundId, cleanup: fundCleanup } = await createFund();
			const { fundCampaignId } = await createFundCampaign(fundId);

			cleanupFunctions.push(fundCleanup, regularUserResult.cleanup);

			await server.drizzleClient
				.delete(usersTable)
				.where(eq(usersTable.id, regularUserResult.userId));

			const fundCampaignResult = await mercuriusClient.query(
				Query_fundCampaign,
				{
					headers: {
						authorization: `bearer ${regularUserResult.authToken}`,
					},
					variables: {
						input: {
							id: fundCampaignId,
						},
					},
				},
			);

			expect(fundCampaignResult.data.fundCampaign).toEqual(null);
			expect(fundCampaignResult.errors).toEqual(
				expect.arrayContaining<TalawaGraphQLFormattedError>([
					expect.objectContaining<TalawaGraphQLFormattedError>({
						extensions: expect.objectContaining<UnauthenticatedExtensions>({
							code: "unauthenticated",
						}),
						message: expect.any(String),
						path: ["fundCampaign"],
					}),
				]),
			);
		});

		test("with 'invalid_arguments' extensions code if the campaign id is not a valid uuid", async () => {
			const adminAuthToken = await getAdminAuthToken();

			const fundCampaignResult = await mercuriusClient.query(
				Query_fundCampaign,
				{
					headers: {
						authorization: `bearer ${adminAuthToken}`,
					},
					variables: {
						input: {
							id: "not-a-uuid",
						},
					},
				},
			);

			expect(fundCampaignResult.data.fundCampaign).toEqual(null);
			expect(fundCampaignResult.errors).toEqual(
				expect.arrayContaining<TalawaGraphQLFormattedError>([
					expect.objectContaining<TalawaGraphQLFormattedError>({
						extensions: expect.objectContaining<InvalidArgumentsExtensions>({
							code: "invalid_arguments",
							issues: [
								{
									argumentPath: ["input", "id"],
									message: expect.any(String),
								},
							],
						}),
						message: expect.any(String),
						path: ["fundCampaign"],
					}),
				]),
			);
		});

		test("with 'arguments_associated_resources_not_found' extensions code if fund campaign is not found", async () => {
			const adminAuthToken = await getAdminAuthToken();
			const { fundId, cleanup: fundCleanup } = await createFund();
			const { fundCampaignId, cleanup } = await createFundCampaign(fundId);

			cleanupFunctions.push(fundCleanup);

			// Remove the fund campaign before querying so its id references a non-existent resource.
			await cleanup();

			const fundCampaignResult = await mercuriusClient.query(
				Query_fundCampaign,
				{
					headers: {
						authorization: `bearer ${adminAuthToken}`,
					},
					variables: {
						input: {
							id: fundCampaignId,
						},
					},
				},
			);

			expect(fundCampaignResult.data.fundCampaign).toEqual(null);
			expect(fundCampaignResult.errors).toEqual(
				expect.arrayContaining<TalawaGraphQLFormattedError>([
					expect.objectContaining<TalawaGraphQLFormattedError>({
						extensions:
							expect.objectContaining<ArgumentsAssociatedResourcesNotFoundExtensions>(
								{
									code: "arguments_associated_resources_not_found",
									issues: [
										{
											argumentPath: ["input", "id"],
										},
									],
								},
							),
						message: expect.any(String),
						path: ["fundCampaign"],
					}),
				]),
			);
		});

		test("with 'unauthorized_action_on_arguments_associated_resources' if non-admin user is not a member of the fund campaign's organization", async () => {
			const regularUserResult = await createRegularUser();
			const { fundId, cleanup: fundCleanup } = await createFund();
			const { fundCampaignId, cleanup: fundCampaignCleanup } =
				await createFundCampaign(fundId);

			cleanupFunctions.push(
				fundCampaignCleanup,
				fundCleanup,
				regularUserResult.cleanup,
			);

			const fundCampaignResult = await mercuriusClient.query(
				Query_fundCampaign,
				{
					headers: {
						authorization: `bearer ${regularUserResult.authToken}`,
					},
					variables: {
						input: {
							id: fundCampaignId,
						},
					},
				},
			);

			expect(fundCampaignResult.data.fundCampaign).toEqual(null);
			expect(fundCampaignResult.errors).toEqual(
				expect.arrayContaining<TalawaGraphQLFormattedError>([
					expect.objectContaining<TalawaGraphQLFormattedError>({
						extensions:
							expect.objectContaining<UnauthorizedActionOnArgumentsAssociatedResourcesExtensions>(
								{
									code: "unauthorized_action_on_arguments_associated_resources",
									issues: [
										{
											argumentPath: ["input", "id"],
										},
									],
								},
							),
						message: expect.any(String),
						path: ["fundCampaign"],
					}),
				]),
			);
		});

		test("with 'unauthenticated' extensions code if authorization token is malformed", async () => {
			const fundCampaignId = faker.string.uuid();
			// Generate a random invalid token instead of using a hard-coded value
			const invalidToken = Buffer.from(faker.string.alphanumeric(32)).toString(
				"base64",
			);

			const fundCampaignResult = await mercuriusClient.query(
				Query_fundCampaign,
				{
					headers: {
						authorization: `bearer ${invalidToken}`,
					},
					variables: {
						input: {
							id: fundCampaignId,
						},
					},
				},
			);

			expect(fundCampaignResult.data.fundCampaign).toEqual(null);
			expect(fundCampaignResult.errors).toEqual(
				expect.arrayContaining<TalawaGraphQLFormattedError>([
					expect.objectContaining<TalawaGraphQLFormattedError>({
						extensions: expect.objectContaining<UnauthenticatedExtensions>({
							code: "unauthenticated",
						}),
						message: expect.any(String),
						path: ["fundCampaign"],
					}),
				]),
			);
		});

		test("with 'unauthenticated' extensions code if authorization token is expired", async () => {
			const fundCampaignId = faker.string.uuid();

			// Generate an expired token with current time - 1 hour
			const expiredTimestamp = Math.floor(Date.now() / 1000) - 3600;
			const payload = {
				exp: expiredTimestamp,
				iat: expiredTimestamp - 3600,
				sub: faker.string.uuid(),
			};
			const expiredToken = Buffer.from(JSON.stringify(payload)).toString(
				"base64",
			);

			const fundCampaignResult = await mercuriusClient.query(
				Query_fundCampaign,
				{
					headers: {
						authorization: `bearer ${expiredToken}`,
					},
					variables: {
						input: {
							id: fundCampaignId,
						},
					},
				},
			);

			expect(fundCampaignResult.data.fundCampaign).toEqual(null);
			expect(fundCampaignResult.errors).toEqual(
				expect.arrayContaining<TalawaGraphQLFormattedError>([
					expect.objectContaining<TalawaGraphQLFormattedError>({
						extensions: expect.objectContaining<UnauthenticatedExtensions>({
							code: "unauthenticated",
						}),
						message: expect.any(String),
						path: ["fundCampaign"],
					}),
				]),
			);
		});
	});

	test("returns fund campaign data if user is organization member", async () => {
		const regularUserResult = await createRegularUser();
		const { fundId, orgId, cleanup: fundCleanup } = await createFund();
		const { fundCampaignId, cleanup: fundCampaignCleanup } =
			await createFundCampaign(fundId);

		cleanupFunctions.push(
			fundCampaignCleanup,
			fundCleanup,
			regularUserResult.cleanup,
		);

		const { cleanup: membershipCleanup } = await addUserToOrg(
			regularUserResult.userId,
			orgId,
		);
		cleanupFunctions.push(membershipCleanup);

		const fundCampaignResult = await mercuriusClient.query(Query_fundCampaign, {
			headers: {
				authorization: `bearer ${regularUserResult.authToken}`,
			},
			variables: {
				input: {
					id: fundCampaignId,
				},
			},
		});

		expect(fundCampaignResult.errors).toBeUndefined();
		expect(fundCampaignResult.data.fundCampaign).toEqual(
			expect.objectContaining({
				id: fundCampaignId,
				goalAmount: expect.any(Number),
				name: expect.any(String),
			}),
		);
	});

	test("returns fund campaign data if user is an administrator", async () => {
		const adminAuthToken = await getAdminAuthToken();
		const { fundId, cleanup: fundCleanup } = await createFund();
		const { fundCampaignId, cleanup: fundCampaignCleanup } =
			await createFundCampaign(fundId);

		cleanupFunctions.push(fundCampaignCleanup, fundCleanup);

		const fundCampaignResult = await mercuriusClient.query(Query_fundCampaign, {
			headers: {
				authorization: `bearer ${adminAuthToken}`,
			},
			variables: {
				input: {
					id: fundCampaignId,
				},
			},
		});

		expect(fundCampaignResult.errors).toBeUndefined();
		expect(fundCampaignResult.data.fundCampaign).toEqual(
			expect.objectContaining({
				id: fundCampaignId,
				amountRaised: expect.any(Number),
				goalAmount: expect.any(Number),
				name: expect.any(String),
			}),
		);
	});
});

// Helper function types
interface TestUser {
	authToken: string;
	userId: string;
	name: string | null;
	cleanup: () => Promise<void>;
}

interface TestFund {
	fundId: string;
	orgId: string;
	cleanup: () => Promise<void>;
}

interface TestFundCampaign {
	fundCampaignId: string;
	cleanup: () => Promise<void>;
}

// test helper functions

async function createRegularUser(): Promise<TestUser> {
	const adminAuthToken = await getAdminAuthToken();

	const userResult = await mercuriusClient.mutate(Mutation_createUser, {
		headers: {
			authorization: `bearer ${adminAuthToken}`,
		},
		variables: {
			input: {
				emailAddress: `email${faker.string.uuid()}@test.com`,
				password: "password123",
				role: "regular",
				name: "Test User",
				isEmailAddressVerified: false,
			},
		},
	});

	if (
		!userResult.data?.createUser?.authenticationToken ||
		!userResult.data?.createUser?.user?.id
	) {
		throw new Error(
			`Failed to create user: ${JSON.stringify(userResult.errors)}`,
		);
	}

	const userId = userResult.data.createUser.user.id;
	const authToken = userResult.data.createUser.authenticationToken;
	const name = userResult.data.createUser.user.name;

	return {
		authToken,
		userId,
		name,
		cleanup: async () => {
			await mercuriusClient.mutate(Mutation_deleteUser, {
				headers: { authorization: `bearer ${adminAuthToken}` },
				variables: { input: { id: userId } },
			});
		},
	};
}

async function createFund(): Promise<TestFund> {
	const adminAuthToken = await getAdminAuthToken();

	// Create organization
	const createOrgResult = await mercuriusClient.mutate(
		Mutation_createOrganization,
		{
			headers: {
				authorization: `bearer ${adminAuthToken}`,
			},
			variables: {
				input: {
					name: `Org ${faker.string.uuid()}`,
					countryCode: "us",
				},
			},
		},
	);

	if (!createOrgResult.data?.createOrganization?.id) {
		throw new Error(
			`Failed to create organization: ${JSON.stringify(createOrgResult.errors)}`,
		);
	}

	const orgId = createOrgResult.data.createOrganization.id;

	// Create fund
	const createFundResult = await mercuriusClient.mutate(Mutation_createFund, {
		headers: {
			authorization: `bearer ${adminAuthToken}`,
		},
		variables: {
			input: {
				name: `Fund ${faker.string.uuid()}`,
				organizationId: orgId,
				isTaxDeductible: false,
			},
		},
	});

	if (!createFundResult.data?.createFund?.id) {
		throw new Error(
			`Failed to create fund: ${JSON.stringify(createFundResult.errors)}`,
		);
	}

	const fundId = createFundResult.data.createFund.id;

	return {
		fundId,
		orgId,
		cleanup: async () => {
			await mercuriusClient.mutate(Mutation_deleteFund, {
				headers: { authorization: `bearer ${adminAuthToken}` },
				variables: { input: { id: fundId } },
			});
			await mercuriusClient.mutate(Mutation_deleteOrganization, {
				headers: { authorization: `bearer ${adminAuthToken}` },
				variables: { input: { id: orgId } },
			});
		},
	};
}

async function createFundCampaign(fundId: string): Promise<TestFundCampaign> {
	const adminAuthToken = await getAdminAuthToken();

	// Create fund Campaign
	const createFundCampaignResult = await mercuriusClient.mutate(
		Mutation_createFundCampaign,
		{
			headers: {
				authorization: `bearer ${adminAuthToken}`,
			},
			variables: {
				input: {
					name: `Fund Campaign ${faker.string.uuid()}`,
					fundId: fundId,
					goalAmount: faker.number.int({ min: 1000, max: 10000 }),
					startAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
					endAt: new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
					currencyCode: "USD",
				},
			},
		},
	);

	if (!createFundCampaignResult.data?.createFundCampaign?.id) {
		throw new Error(
			`Failed to create fund campaign: ${JSON.stringify(
				createFundCampaignResult.errors,
			)}`,
		);
	}

	const fundCampaignId = createFundCampaignResult.data.createFundCampaign.id;

	return {
		fundCampaignId,
		cleanup: async () => {
			await mercuriusClient.mutate(Mutation_deleteFundCampaign, {
				headers: { authorization: `bearer ${adminAuthToken}` },
				variables: { input: { id: fundCampaignId } },
			});
		},
	};
}

async function addUserToOrg(
	userId: string,
	orgId: string,
): Promise<{ cleanup: () => Promise<void> }> {
	const adminAuthToken = await getAdminAuthToken();

	await mercuriusClient.mutate(Mutation_createOrganizationMembership, {
		headers: {
			authorization: `bearer ${adminAuthToken}`,
		},
		variables: {
			input: {
				memberId: userId,
				organizationId: orgId,
				role: "regular",
			},
		},
	});

	return {
		cleanup: async () => {
			await mercuriusClient.mutate(Mutation_deleteOrganizationMembership, {
				headers: { authorization: `bearer ${adminAuthToken}` },
				variables: {
					input: { memberId: userId, organizationId: orgId },
				},
			});
		},
	};
}
