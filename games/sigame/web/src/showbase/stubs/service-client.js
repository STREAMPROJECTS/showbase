// Showbase build stub for SDKs of SIGame online services (SIContent, SIStorage, SIStatistics,
// AppRegistry, AccountService) and OpenAI. Showbase does not use these services: any attempt
// to create a client fails instead of making a request.
const NOT_AVAILABLE = 'This online service is not available in the Showbase build';

export default class ServiceClientStub {
	constructor() {
		throw new Error(NOT_AVAILABLE);
	}
}

export class SIContentServiceError extends Error { }

export class SIStorageServiceError extends Error { }

export class AccountServiceClient extends ServiceClientStub { }
