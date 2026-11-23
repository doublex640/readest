import { IconBaseProps } from 'react-icons';
import { GenIcon } from 'react-icons/lib';

/** HarmonyOS-style four dots at the corners of a square. */
export function ToolbarSettingsIcon(props: IconBaseProps) {
  return GenIcon({
    tag: 'svg',
    attr: { viewBox: '0 0 24 24', fill: 'currentColor' },
    child: [
      { tag: 'circle', attr: { cx: '8', cy: '8', r: '2' }, child: [] },
      { tag: 'circle', attr: { cx: '16', cy: '8', r: '2' }, child: [] },
      { tag: 'circle', attr: { cx: '8', cy: '16', r: '2' }, child: [] },
      { tag: 'circle', attr: { cx: '16', cy: '16', r: '2' }, child: [] },
    ],
  })(props);
}
