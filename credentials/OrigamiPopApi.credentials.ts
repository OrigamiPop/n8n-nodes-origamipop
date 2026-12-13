// ✦ OrigamiPop: imagined by a human, built by AI.
// API key credential for the OrigamiPop Rent Roll & T-12 API.

import type {
	IAuthenticateGeneric,
	ICredentialTestRequest,
	ICredentialType,
	Icon,
	INodeProperties,
} from 'n8n-workflow';

export class OrigamiPopApi implements ICredentialType {
	name = 'origamiPopApi';

	displayName = 'OrigamiPop API';

	icon: Icon = { light: 'file:../icons/origamipop.svg', dark: 'file:../icons/origamipop.svg' };

	documentationUrl =
		'https://github.com/OrigamiPop/n8n-nodes-origamipop?tab=readme-ov-file#credentials';

	properties: INodeProperties[] = [
		{
			displayName:
				'No key yet? Get one with 5 free reads, no sign-up: POST https://api.origamipop.app/v1/keys/free, or use the free checker on origamipop.app.',
			name: 'notice',
			type: 'notice',
			default: '',
		},
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			placeholder: 'op_live_...',
			description: 'Your OrigamiPop API key. It starts with op_live_.',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: {
			headers: {
				Authorization: '=Bearer {{$credentials.apiKey}}',
			},
		},
	};

	test: ICredentialTestRequest = {
		request: {
			baseURL: 'https://api.origamipop.app',
			url: '/v1/account',
			method: 'GET',
			headers: { 'user-agent': 'n8n-nodes-origamipop/0.1.0' },
		},
	};
}
