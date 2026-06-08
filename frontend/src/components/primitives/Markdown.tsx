/* ============================================================
   Substrate Observe — Markdown renderer for Session Turns screen.
   Converts markdown strings into React elements with Substrate design tokens.
   Uses react-markdown + remarkGFM (no dangerouslySetInnerHTML).
   ============================================================ */
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CC, FONT } from '../../lib/tokens';

interface MarkdownProps {
  content: string;
}

/** Custom renderers matching the Substrate dark theme. */
const components: Record<string, unknown> = {
  // Inline code — subtle background pill
  code({ className, children, ...props }: { node?: unknown; className?: string; children: React.ReactNode } & Record<string, unknown>) {
    const isInline = !className?.includes('language-');
    if (isInline) {
      return (
        <code
          {...props}
          style={{
            background: CC.ink3,
            padding: '1px 5px',
            borderRadius: 3,
            fontFamily: FONT.mono,
            fontSize: '0.88em',
            color: CC.frostSoft,
          }}
        >
          {children}
        </code>
      );
    }
    // Fenced code block — rendered inside <pre>
    return (
      <code className={className as string} {...props}>
        {children}
      </code>
    );
  },
  // Code fence wrapper
  pre({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <pre
        {...props}
        style={{
          background: CC.ink2,
          border: `1px solid ${CC.ruleSoft}`,
          borderRadius: 4,
          padding: '10px 14px',
          margin: '8px 0',
          overflowX: 'auto',
          fontSize: 13,
          lineHeight: 1.5,
        }}
      >
        {children}
      </pre>
    );
  },
  // Tables from GFM
  table({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <table
        {...props}
        style={{
          borderCollapse: 'collapse',
          width: '100%',
          margin: '8px 0',
          fontSize: 13,
        }}
      >
        {children}
      </table>
    );
  },
  th({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <th
        {...props}
        style={{
          padding: '6px 10px',
          border: `1px solid ${CC.ruleSoft}`,
          background: CC.ink2,
          textAlign: 'left' as const,
          fontWeight: 600,
          fontSize: 12,
        }}
      >
        {children}
      </th>
    );
  },
  td({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <td
        {...props}
        style={{
          padding: '6px 10px',
          border: `1px solid ${CC.ruleSoft}`,
          fontSize: 13,
        }}
      >
        {children}
      </td>
    );
  },
  // Paragraphs — tighter spacing inside panels
  p({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <p
        {...props}
        style={{
          margin: '4px 0',
          lineHeight: 1.6,
          color: CC.frostSoft,
        }}
      >
        {children}
      </p>
    );
  },
  // Lists — tighter spacing
  ul({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <ul
        {...props}
        style={{
          margin: '4px 0',
          paddingLeft: 20,
          lineHeight: 1.6,
          color: CC.frostSoft,
        }}
      >
        {children}
      </ul>
    );
  },
  ol({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <ol
        {...props}
        style={{
          margin: '4px 0',
          paddingLeft: 20,
          lineHeight: 1.6,
          color: CC.frostSoft,
        }}
      >
        {children}
      </ol>
    );
  },
  // Headings — subtle emphasis
  h1({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <h1
        {...props}
        style={{
          fontSize: 20,
          fontWeight: 700,
          margin: '8px 0',
          color: CC.frost,
        }}
      >
        {children}
      </h1>
    );
  },
  h2({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <h2
        {...props}
        style={{
          fontSize: 17,
          fontWeight: 600,
          margin: '8px 0',
          color: CC.frostSoft,
        }}
      >
        {children}
      </h2>
    );
  },
  h3({ children, ...props }: { children: React.ReactNode } & Record<string, unknown>) {
    return (
      <h3
        {...props}
        style={{
          fontSize: 15,
          fontWeight: 600,
          margin: '6px 0',
          color: CC.frostSoft,
        }}
      >
        {children}
      </h3>
    );
  },
};

export default function Markdown({ content }: MarkdownProps) {
  return (
    <div style={{ minWidth: 0, flex: 1 }}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
}
