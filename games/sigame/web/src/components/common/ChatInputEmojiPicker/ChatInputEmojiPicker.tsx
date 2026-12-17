import * as React from 'react';
import { useState } from 'react';
import EmojiPicker, { Categories, CategoryConfig, EmojiClickData, EmojiStyle, SkinTones, Theme } from 'emoji-picker-react';
import localization from '../../../model/resources/localization';
import { connect } from 'react-redux';
import State from '../../../state/State';

import './ChatInputEmojiPicker.css';

interface ChatInputEmojiPickerProps {
	emojiCultures?: string[];

	onEmojiClick: (emojiData: EmojiClickData, e: MouseEvent) => void;
}

/**
 * Showbase: the picker in Russian (owner, 2026-12-17: no English in a Russian room). Its search only knows English
 * keywords, and the Russian keyword data would add ~300 KB to every player's download, so a Russian room has no
 * search, only the Russian category names.
 */
const russianCategories: CategoryConfig[] = [
	{ category: Categories.SUGGESTED, name: 'Недавние' },
	{ category: Categories.SMILEYS_PEOPLE, name: 'Смайлы и люди' },
	{ category: Categories.ANIMALS_NATURE, name: 'Животные и природа' },
	{ category: Categories.FOOD_DRINK, name: 'Еда и напитки' },
	{ category: Categories.TRAVEL_PLACES, name: 'Путешествия' },
	{ category: Categories.ACTIVITIES, name: 'Занятия' },
	{ category: Categories.OBJECTS, name: 'Предметы' },
	{ category: Categories.SYMBOLS, name: 'Символы' },
	{ category: Categories.FLAGS, name: 'Флаги' },
];

const mapStateToProps = (state: State) => ({
	emojiCultures: state.common.emojiCultures,
});

export function ChatInputEmojiPicker(props: ChatInputEmojiPickerProps): JSX.Element | null {
	const [isEmojiPickerOpened, setIsEmojiPickerOpened] = useState(false);

	const onEmojiPickerButtonClick = () => {
		setIsEmojiPickerOpened(!isEmojiPickerOpened);
	};

	if (props.emojiCultures && !props.emojiCultures.includes(localization.getLanguage())) {
		return null;
	}

	return (
		<div className={'pickerWrapper'}>
			<button
				type={'button'}
				className={'standard chatEmojiPickerButton'}
				onClick={onEmojiPickerButtonClick}
				title={localization.pickAnEmoji}
			>🙂
			</button>

			{(() => {
				if (isEmojiPickerOpened) {
					return <EmojiPicker
						skinTonesDisabled={true}
						defaultSkinTone={SkinTones.NEUTRAL}
						emojiStyle={EmojiStyle.NATIVE}
						previewConfig={{ showPreview: false }}
						onEmojiClick={(d, e) => { props.onEmojiClick(d, e); setIsEmojiPickerOpened(false); }}
						width={'100%'}
						autoFocusSearch={false}
						theme={Theme.DARK}
						{...(localization.getLanguage() === 'ru' ? { categories: russianCategories, searchDisabled: true } : {})}
					/>;
				} else {
					return null;
				}
			})()}
		</div>
	);
}

export default connect(mapStateToProps)(ChatInputEmojiPicker);
