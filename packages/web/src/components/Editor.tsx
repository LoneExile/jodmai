/** The words of a mail: formatted, or plain text alone. */
import { escapeHtml } from '@jodmai/core/reply';
import { EditorContent, type Editor as TipTap, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Bold, Italic, Link2, List, ListOrdered, Quote, Underline } from 'lucide-react';
import { useEffect } from 'react';

export const asHtml = (text: string) =>
  text
    .split('\n')
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join('');

/** Anything that plain text would lose. */
export const isFormatted = (html: string) => /<(?!\/?(?:p|br|blockquote)\b)/i.test(html);

const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

type Props = {
  html: string;
  /** Where the caret starts; nowhere when not given. */
  focus: 'start' | 'end' | false;
  formatting: boolean;
  disabled: boolean;
  /** `text` is the words roughly, to show in lists; the server makes the mail's own. */
  onChange(html: string, text: string): void;
};

export function RichText({ html, focus, formatting, disabled, onChange }: Props) {
  const editor = useEditor({
    // No trailing paragraph of the editor's own: opening a draft must not rewrite it.
    extensions: [
      StarterKit.configure({ link: { openOnClick: false }, heading: false, trailingNode: false }),
    ],
    content: html,
    autofocus: focus,
    editorProps: {
      attributes: {
        class: 'jm-editor min-h-32 px-4 py-3 font-mail text-body outline-none',
        role: 'textbox',
        'aria-label': 'Message',
        'aria-multiline': 'true',
      },
    },
    onUpdate: ({ editor }) => onChange(editor.getHTML(), editor.getText({ blockSeparator: '\n' })),
  });
  useEffect(() => editor?.setEditable(!disabled, false), [editor, disabled]);
  if (!editor) return null;
  return (
    <>
      <EditorContent editor={editor} />
      {formatting && <Formats editor={editor} />}
    </>
  );
}

function Formats({ editor }: { editor: TipTap }) {
  const on = useEditorState({
    editor,
    selector: ({ editor }) => ({
      bold: editor.isActive('bold'),
      italic: editor.isActive('italic'),
      underline: editor.isActive('underline'),
      bulletList: editor.isActive('bulletList'),
      orderedList: editor.isActive('orderedList'),
      blockquote: editor.isActive('blockquote'),
      link: editor.isActive('link'),
    }),
  });
  const link = () => {
    if (on.link) return editor.chain().focus().unsetLink().run();
    const address = window.prompt('Link address', 'https://')?.trim();
    if (address && SAFE_LINK.test(address) && !/^https:\/\/$/.test(address)) {
      editor.chain().focus().setLink({ href: address }).run();
    }
  };
  const formats = [
    ['Bold', Bold, on.bold, () => editor.chain().focus().toggleBold().run()],
    ['Italic', Italic, on.italic, () => editor.chain().focus().toggleItalic().run()],
    ['Underline', Underline, on.underline, () => editor.chain().focus().toggleUnderline().run()],
    ['Bulleted list', List, on.bulletList, () => editor.chain().focus().toggleBulletList().run()],
    [
      'Numbered list',
      ListOrdered,
      on.orderedList,
      () => editor.chain().focus().toggleOrderedList().run(),
    ],
    ['Quote', Quote, on.blockquote, () => editor.chain().focus().toggleBlockquote().run()],
    ['Link', Link2, on.link, link],
  ] as const;
  return (
    <div role="toolbar" aria-label="Formatting" className="flex flex-wrap gap-1 px-3 pb-1">
      {formats.map(([name, Icon, active, run]) => (
        <button
          key={name}
          type="button"
          aria-label={name}
          title={name}
          aria-pressed={active}
          onMouseDown={(event) => event.preventDefault()}
          onClick={run}
          className={`flex size-9 items-center justify-center rounded-md pointer-coarse:size-11 ${active ? 'bg-accent-soft text-accent' : 'text-text-muted hover:bg-bg-hover'}`}
        >
          <Icon className="size-4" aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
