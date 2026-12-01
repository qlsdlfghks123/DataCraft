/**
 * Renders a release body (GitHub Markdown) as plain blocks: headings, bullet
 * lists and paragraphs. Links and inline markup stay as text, so nothing in a
 * release note can inject HTML into the page.
 */
export function ReleaseNotes({ body }: { body: string }) {
  const blocks: React.ReactNode[] = [];
  let list: string[] = [];
  let para: string[] = [];
  const flush = () => {
    if (list.length) {
      blocks.push(
        <ul key={`l${blocks.length}`} className="ml-5 list-disc space-y-1">
          {list.map((item, i) => (
            <li key={i}>{item}</li>
          ))}
        </ul>,
      );
      list = [];
    }
    if (para.length) {
      blocks.push(<p key={`p${blocks.length}`}>{para.join(" ")}</p>);
      para = [];
    }
  };
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    const bullet = /^[-*]\s+(.*)$/.exec(line);
    if (!line) {
      flush();
    } else if (heading) {
      flush();
      blocks.push(
        <h3 key={`h${blocks.length}`} className="pt-2 font-semibold text-foreground">
          {heading[1]}
        </h3>,
      );
    } else if (bullet) {
      if (para.length) flush();
      list.push(bullet[1]);
    } else {
      if (list.length) flush();
      para.push(line);
    }
  }
  flush();
  return <div className="flex flex-col gap-3 text-[15px] leading-7 text-muted-foreground">{blocks}</div>;
}
