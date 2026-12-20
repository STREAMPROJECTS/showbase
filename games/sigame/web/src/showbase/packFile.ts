import * as React from 'react';

/**
 * A file of the pack keeps the engine's own address everywhere in the client, because the engine counts the finished
 * sounds and videos by it. Only the element that shows the file asks here where the page can take it.
 * The address is empty when the file did not arrive.
 */
export function packFile(uri: string): string | Promise<string> {
	return window.showbaseSigame?.media(uri) ?? uri;
}

/** The same for a component: empty while the file is still on its way. */
export function usePackFile(uri: string): string {
	const found = React.useMemo(() => packFile(uri), [uri]);
	const [arrived, setArrived] = React.useState<{ found: unknown, address: string } | null>(null);

	React.useEffect(() => {
		if (typeof found === 'string') {
			return;
		}

		let gone = false;

		found.then(address => {
			if (!gone) {
				setArrived({ found, address });
			}
		});

		return () => {
			gone = true;
		};
	}, [found]);

	if (typeof found === 'string') {
		return found;
	}

	return arrived?.found === found ? arrived.address : '';
}
