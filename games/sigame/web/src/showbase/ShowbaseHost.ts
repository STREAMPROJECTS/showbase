import BrowserHost from '../host/BrowserHost';

/**
 * Browser host inside a Showbase room page: no license screen (the organizer runs the game),
 * no address bar or history changes (the page belongs to Showbase), no outside package sources.
 */
export default class ShowbaseHost extends BrowserHost {
	constructor() {
		super(false);
	}

	isLicenseAccepted(): boolean {
		return true;
	}

	acceptLicense(): void { }

	loadNavigationState(): any {
		return null;
	}

	saveNavigationState(_state: any, _url: string | null | undefined, _popCurrentState = false): void { }

	copyUriToClipboard(): void { }

	getPackageSource(_packageId?: string): string | undefined {
		return undefined;
	}

	getAlternativePackageSource(): string | undefined {
		return undefined;
	}

	exitApp(): void {
		window.showbaseSigame?.leave();
	}
}
