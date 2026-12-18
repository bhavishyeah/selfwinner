import React, { useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { ARTICLE_CSS } from './ArticleBody';

export interface RichTextEditorProps {
  // HTML to start from. Change the component's `key` to load a different document.
  value: string;
  onChange: (html: string) => void;
  // Uploads an image and resolves its site URL (/blog-media/<id>).
  onUploadImage: (file: File) => Promise<{ url: string }>;
  onError?: (message: string) => void;
}

const EDITOR_CSS = `
${ARTICLE_CSS}
.sw-editor .ProseMirror { min-height: 20rem; padding: 1rem; outline: none; }
.sw-editor .ProseMirror img.ProseMirror-selectednode { outline: 2px solid #7c3aed; }
`;

// The only file that knows about TipTap. Swap the editor library here and nowhere else.
const RichTextEditor: React.FC<RichTextEditorProps> = ({ value, onChange, onUploadImage, onError }) => {
  const fileInput = useRef<HTMLInputElement>(null);

  const editor = useEditor({
    // The server allow-list has h2 to h4 only, so the editor offers h2 and h3.
    extensions: [StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false } }), Image],
    content: value,
    shouldRerenderOnTransaction: true,
    onUpdate: ({ editor: instance }) => onChange(instance.getHTML()),
    editorProps: { attributes: { 'aria-label': 'Post body', class: 'sw-article' } }
  });

  if (!editor) return <div className="rounded-lg border border-slate-200 p-4 text-sm text-slate-500">Loading editor...</div>;

  const chain = () => editor.chain().focus();
  const btn = (label: string, active: boolean, run: () => void) => (
    <button
      type="button"
      key={label}
      onClick={run}
      aria-pressed={active}
      className={`rounded-md border px-2.5 py-1 text-xs font-semibold ${active ? 'border-purple-300 bg-purple-100 text-purple-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'}`}
    >
      {label}
    </button>
  );

  const setLink = () => {
    const previous = editor.getAttributes('link').href || '';
    const url = window.prompt('Link address (https://...)', previous);
    if (url === null) return;
    if (url.trim() === '') {
      chain().extendMarkRange('link').unsetLink().run();
      return;
    }
    if (!/^(https?:\/\/|mailto:)/i.test(url.trim())) {
      onError?.('Links must start with https://, http:// or mailto:');
      return;
    }
    chain().extendMarkRange('link').setLink({ href: url.trim() }).run();
  };

  const pickImage = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const { url } = await onUploadImage(file);
      const alt = window.prompt('Describe the image for people who cannot see it (alt text)', '') || '';
      chain().setImage({ src: url, alt }).run();
    } catch (err: any) {
      onError?.(err?.response?.data?.message || err?.message || 'Image upload failed');
    }
  };

  return (
    <div className="sw-editor rounded-lg border border-slate-300 bg-white">
      <style>{EDITOR_CSS}</style>
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 bg-slate-50 p-2" role="toolbar" aria-label="Formatting">
        {btn('H2', editor.isActive('heading', { level: 2 }), () => chain().toggleHeading({ level: 2 }).run())}
        {btn('H3', editor.isActive('heading', { level: 3 }), () => chain().toggleHeading({ level: 3 }).run())}
        {btn('Bold', editor.isActive('bold'), () => chain().toggleBold().run())}
        {btn('Italic', editor.isActive('italic'), () => chain().toggleItalic().run())}
        {btn('Link', editor.isActive('link'), setLink)}
        {btn('Bullets', editor.isActive('bulletList'), () => chain().toggleBulletList().run())}
        {btn('Numbers', editor.isActive('orderedList'), () => chain().toggleOrderedList().run())}
        {btn('Quote', editor.isActive('blockquote'), () => chain().toggleBlockquote().run())}
        {btn('Code', editor.isActive('codeBlock'), () => chain().toggleCodeBlock().run())}
        {btn('Image', false, () => fileInput.current?.click())}
        <input ref={fileInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif" className="hidden" onChange={pickImage} aria-label="Insert image" />
      </div>
      <EditorContent editor={editor} />
    </div>
  );
};

export default RichTextEditor;
