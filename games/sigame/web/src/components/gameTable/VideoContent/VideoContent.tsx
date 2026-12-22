import * as React from 'react';
import { useRef, useEffect, useCallback } from 'react';
import State from '../../../state/State';
import { connect } from 'react-redux';
import { getPreloadedVideoUri } from '../../../logic/contentPreloader';
import getErrorMessage from '../../../utils/ErrorHelpers';
import localization from '../../../model/resources/localization';
import getExtension from '../../../utils/FileHelper';
import { useAppDispatch } from '../../../state/hooks';
import { onMediaEnded, onMediaLoaded } from '../../../state/serverActions';
import { addOperationErrorMessage } from '../../../state/room2Slice';
import { mediaTimeLeftChanged } from '../../../state/uiSlice';
import MediaTimer from '../MediaTimer/MediaTimer';
import { usePackFile } from '../../../showbase/packFile';

import './VideoContent.css';
import spinnerSvg from '../../../../assets/images/spinner.svg';

interface VideoContentProps {
	soundVolume: number;
	uri: string;

	/** Where the page takes the video from. */
	file: string;
	isMediaStopped: boolean;
	autoPlayEnabled: boolean;
	isVisible: boolean;
}

const mapStateToProps = (state: State) => ({
	soundVolume: state.settings.soundVolume,
	isMediaStopped: state.room2.stage.isGamePaused || state.table.isMediaStopped,
	isVisible: state.ui.isVisible,
});

export const VideoContent: React.FC<VideoContentProps> = ({
	soundVolume,
	uri,
	file,
	isMediaStopped,
	autoPlayEnabled,
	isVisible,
}) => {
	const videoRef = useRef<HTMLVideoElement>(null);
	const playPromiseRef = useRef<Promise<void> | null>(null);
	const completedRef = useRef(false);

	// Track previous values to match componentDidUpdate behavior
	const prevPropsRef = useRef({
		uri: '',
		soundVolume: 0,
		isMediaStopped: false,
		isVisible: true,
		autoPlayEnabled: false
	});

	const appDispatch = useAppDispatch();

	const operationError = useCallback((message: string) => {
		appDispatch(addOperationErrorMessage(message));
	}, [appDispatch]);

	const onMediaCompleted = useCallback(() => {
		appDispatch(onMediaEnded({ contentType: 'video', contentValue: uri }));
	}, [appDispatch, uri]);

	/** A page nobody has touched may play only in silence: it shows the video and tells its end, the sound joins with the first touch. */
	const start = useCallback((video: HTMLVideoElement) => {
		playPromiseRef.current = video.play().catch((e) => {
			if (e instanceof DOMException && e.name === 'NotAllowedError' && !video.muted) {
				video.muted = true;
				return video.play().catch((again) => operationError(getErrorMessage(again)));
			}

			operationError(getErrorMessage(e));
		});
	}, [operationError]);

	const play = useCallback(() => {
		const video = videoRef.current;

		if (video) {
			video.muted = false;
			start(video);
		}
	}, [start]);

	useEffect(() => {
		const sound = () => {
			if (videoRef.current) {
				videoRef.current.muted = false;
			}
		};

		document.addEventListener('click', sound);
		document.addEventListener('keydown', sound);

		return () => {
			document.removeEventListener('click', sound);
			document.removeEventListener('keydown', sound);
		};
	}, []);

	// The browser says nothing when it refuses to start the video by itself: the video just stands still
	const onCanPlay = useCallback(() => {
		const video = videoRef.current;

		if (video && video.paused && !isMediaStopped && isVisible && !completedRef.current) {
			start(video);
		}
	}, [isMediaStopped, isVisible, start]);

	// ComponentDidMount equivalent
	useEffect(() => {
		if (!videoRef.current || uri.length === 0) {
			return;
		}

		videoRef.current.volume = soundVolume;

		// The address of a file of the pack says nothing about its type
		const ext = file === uri ? getExtension(uri) : null;
		const canPlay = ext && videoRef.current.canPlayType('video/' + ext);

		if (canPlay === '') {
			operationError(`${localization.unsupportedMediaType}: ${ext}`);
		}

		// Initialize previous props
		prevPropsRef.current = {
			uri,
			soundVolume,
			isMediaStopped,
			isVisible,
			autoPlayEnabled
		};

		return () => {
			appDispatch(mediaTimeLeftChanged({ uri, timeLeft: 0 }));

			if (videoRef.current) {
				videoRef.current.src = '';
				videoRef.current.load();
			}
		};
	}, []);

	// Single ComponentDidUpdate equivalent
	useEffect(() => {
		const video = videoRef.current;
		const prevProps = prevPropsRef.current;

		if (!video) {
			return;
		}

		// Handle URI changes
		if (uri !== prevProps.uri) {
			// The component is reused when another video takes its place, and the new video is not completed yet
			completedRef.current = false;

			if (uri !== video.currentSrc) {
				video.load();
			}
		}

		// Handle media stopped and visibility changes
		if (isMediaStopped !== prevProps.isMediaStopped || isVisible !== prevProps.isVisible) {
			if (isMediaStopped || !isVisible) {
				if (playPromiseRef.current) {
					playPromiseRef.current.then(() => video.pause());
				} else {
					video.pause();
				}
			} else if (!completedRef.current) {
				start(video);
			}
		}

		// Handle autoplay changes
		if (autoPlayEnabled !== prevProps.autoPlayEnabled) {
			play();
		}

		// Handle volume changes
		if (soundVolume !== prevProps.soundVolume) {
			video.volume = soundVolume;
		}

		// Update previous props for next render
		prevPropsRef.current = {
			uri,
			soundVolume,
			isMediaStopped,
			isVisible,
			autoPlayEnabled
		};
	}, [uri, soundVolume, isMediaStopped, isVisible, autoPlayEnabled, start, play]);

	// Report the time left to the countdown shown to the showman
	const onTimeUpdate = useCallback(() => {
		const video = videoRef.current;

		if (video && Number.isFinite(video.duration)) {
			appDispatch(mediaTimeLeftChanged({ uri, timeLeft: Math.ceil(video.duration - video.currentTime) }));
		}
	}, [appDispatch, uri]);

	const onVideoEnded = useCallback(() => {
		if (!isMediaStopped && isVisible) {
			completedRef.current = true;
			onMediaCompleted();
		}
	}, [isMediaStopped, isVisible, onMediaCompleted]);

	return (
		<div className='video-host'>
			<video
				ref={videoRef}
				autoPlay={!isMediaStopped && isVisible}
				onEnded={onVideoEnded}
				onTimeUpdate={onTimeUpdate}
				onCanPlayThrough={onCanPlay}
				crossOrigin="anonymous"
				onLoadedData={() => appDispatch(onMediaLoaded())}>
				<source src={getPreloadedVideoUri(uri) ?? file} />
			</video>

			<MediaTimer />
		</div>
	);
};

const LoadedVideoContent = connect(mapStateToProps)(VideoContent);

/** The video element appears when its file is here: until then the table shows that it is loading. */
export default function VideoContentLoader(props: { uri: string, autoPlayEnabled: boolean }): JSX.Element {
	const file = usePackFile(props.uri);

	return file
		? <LoadedVideoContent key={props.uri} file={file} {...props} />
		: <div className='video-host'><img alt='spinner' className='spinnerImg' src={spinnerSvg} /></div>;
}
