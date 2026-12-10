# Images

- Resolve image paths relative to the Markdown file and verify every file exists before writing the page.
- Attachment names come from local filenames. When two images share a basename, upload a copy named with the nearest unique parent folder as prefix, for example `one-diagram.svg` and `two-diagram.svg`.
- On push, image order follows the Markdown. Keep existing image size and layout unless the Markdown changes them, and re-upload only image files that changed.
- If an upload succeeds but the image cannot be placed, stop and report the attachment and page URL.

## Source Links

When a same-stem `.d2` or `.excalidraw` file sits next to an image, add a link to it in a centered paragraph directly after the image. Derive the URL from frontmatter `source` and `sourceUrl`; if it cannot be derived safely, report the missing link instead of guessing.

Use `Source D2 file` or `Source excalidraw file` for new links and keep existing labels. Source files are never uploaded as attachments, and Markdown keeps its source-relative links.
