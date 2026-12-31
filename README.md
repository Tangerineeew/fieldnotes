# Fieldnotes

**English** | [简体中文](README.zh-CN.md)

**Write it down once. Have it on every trip.**

Fieldnotes is a private Markdown library inside [TREK](https://github.com/mauriceboe/TREK), the self-hosted trip planner. Keep how to get around a city, how to behave at a temple or which apps are worth installing in your own library, then bring the right notes into each trip as live references or snapshots.

Works with TREK 4.1 or later; add [Trip Fieldnotes](https://github.com/Tangerineeew/fieldnotes-trip) to read notes in trips · Actively maintained, see [Releases](https://github.com/Tangerineeew/fieldnotes/releases) · [MIT licence](./LICENSE)

## Screenshots

![Fieldnotes: the library in columns in the light theme in Safari on a MacBook, with the same note in the dark theme on an iPhone in front](./docs/screenshot.png)

## What it does

The notes built into TREK belong to a single trip. Fieldnotes keeps your notes in one library you own and reuse across trips: a Yunnan transit cheat sheet written once can sit in every trip there, and still follow your edits. Unlike notes kept in Notion or Obsidian, they stay on your TREK server, and your travel companions read them inside the trip they are planning.

On its own, Fieldnotes is your library. To read notes inside a trip, add its companion [Trip Fieldnotes](https://github.com/Tangerineeew/fieldnotes-trip), which gives every trip a notes tab; Fieldnotes keeps the notes, Trip Fieldnotes shows them.

### Writing

The editor is built on Markdown and follows the conventions of common Markdown editors: what you write is always plain text, and what you see is the formatted result.

<table>
<tr>
<td width="50%" valign="top">
<p><b>Live rendering</b><br>Headings, lists, tables, quotes and links are shown formatted as you type. Markdown symbols appear only where the cursor is, so they are there when you edit and out of the way when you read.</p>
<p><b>Slash menu</b><br>Type <code>/</code> on an empty line to insert a heading, to-do list, bulleted list, quote, divider, image, PDF or a piece of HTML. Each entry shows the Markdown it stands for, so you can type it directly once you know it.</p>
<p><b>Keyboard shortcuts</b><br><kbd>⌘B</kbd> bold, <kbd>⌘I</kbd> italic, <kbd>⌘E</kbd> inline code, <kbd>⌘⇧X</kbd> strikethrough, <kbd>⌘K</kbd> link, <kbd>⌘1</kbd>–<kbd>⌘6</kbd> heading levels, and <kbd>⌘0</kbd> back to plain text. Use <kbd>Ctrl</kbd> on Windows and Linux.</p>
</td>
<td width="50%" valign="top"><img src="./docs/editor.png" alt="The editor: a note with folded properties, headings, a tip callout and a table, shown formatted while editing" width="100%"></td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top"><p><b>🖼️ Images saved with the note</b><br>Paste a photo or drop it into a note. It is compressed in the browser (longest side at most 2560 pixels; GIFs are kept as they are, so they still move) and saved with the note on your TREK server, so it still shows if the original website goes away.</p></td>
<td width="33%" valign="top"><p><b>🔗 Links between notes</b><br>Type <code>[[</code> and pick a note to link to it, or add <code>#</code> to link one of its headings. Links keep working after the note is renamed. Each note lists the notes that link to it, with the line that mentions it, and below them the notes that name it without a link, ready to be linked in one click.</p></td>
<td width="33%" valign="top"><p><b>🧩 Notes inside notes</b><br>Put <code>![[</code> on a line of its own to show another note, or one of its sections, right there. It always shows that note as it is now, so a transport cheat sheet written once can sit in every city guide.</p></td>
</tr>
<tr>
<td width="33%" valign="top"><p><b>💾 Automatic saving</b><br>Edits are saved as you type, and a short notice at the bottom says so. A note can run to 200,000 characters. <kbd>⌘Z</kbd> and <kbd>⌘⇧Z</kbd> undo and redo only your own changes, never those of people editing with you.</p></td>
<td width="33%" valign="top"><p><b>🕘 Version history</b><br>Fieldnotes keeps a version each time editing pauses: every one from the last day, one a day for a month and one a week for a year. Open any of them to read it and restore it if you need it back; the text it replaces is kept as a version too.</p></td>
<td width="33%" valign="top"><p><b>📄 PDFs you can read in place</b><br>Drop in a booking confirmation, a ticket or a museum map, up to 10 MB. It reads right inside the note, a page at a time, or every page at once in a full view. Like images, it is saved with the note on your TREK server.</p></td>
</tr>
<tr>
<td width="33%" valign="top"><p><b>💡 Callouts</b><br>Write <code>&gt; [!tip]</code>, <code>[!warning]</code> or <code>[!danger]</code> to turn a quote into a tinted box for the things not to miss, the way Obsidian does. Add <code>-</code> after the type to fold it until it is needed.</p></td>
<td width="33%" valign="top"><p><b>🧭 Outline</b><br>A long guide gets an outline button. It lists the headings, and choosing one takes you straight there.</p></td>
<td width="33%" valign="top"><p><b>⚡ Quick open</b><br><kbd>⌘O</kbd> lists the notes you opened last and finds any note as you type. Start with <code>&gt;</code> to run a command, or <code>#</code> to jump to a heading of the note you are reading; <kbd>⌘K</kbd> opens the commands directly.</p></td>
</tr>
<tr>
<td colspan="3" valign="top"><p><b>🌐 Web pages as mentions and cards</b><br>Paste an address and it stays a link; the small menu under it can turn it into a mention, with the site's icon and the page's title in the sentence, or, on a line of its own or alone in a list item, a bookmark card with its title, description and picture. An address already in the note changes the same way, from the right-click menu or by typing <code>/</code> after it. Paste what an app copies when you share, and the same menu can replace all of it with one link, titled from the text when the page gives no title. YouTube, Bilibili, Vimeo, Douyin and TikTok links can be video cards, which play in a new tab. Links to YouTube, Vimeo, Douyin, TikTok, Wikipedia and GitHub show theirs right away; any other website has to be allowed first (see <a href="#setup">Setup</a>), and until then a card shows its site's name, or the one you give it, and its address.</p></td>
</tr>
</table>

### Organising

<table>
<tr>
<td width="50%" valign="top"><img src="./docs/library.png" alt="The library in columns: folders, sub-folders and notes, with the chosen note previewed on the right" width="100%"></td>
<td width="50%" valign="top">
<p><b>Folders</b><br>Organise notes in folders and sub-folders, as deep as you need, and browse them in columns as in the Finder, where folders stand on a tint of their own and an arrow points to the column they open: one click previews a note, a second opens it. The columns grow with the window, from a laptop to a 27-inch display, and always fit on the page. Drag a note onto a folder to move it, or choose Move to… from its menu, which works on a phone too; folders move the same way. Command-click or Shift-click several notes to move or delete them together, and drag the line between two columns to make them wider. A folder can only be deleted once it is empty, so no note is lost by accident.</p>
<p><b>Icons</b><br>Notes and folders, a trip's folders included, can have an emoji or an uploaded image, which is cropped to a centred square.</p>
<p><b>Two libraries</b><br>Every note and folder sits in one of two libraries. The private library holds your own notes and the ones others share with you; the public library holds what everyone signed in to your TREK can read, and you write and arrange there as you do in the private one. To move something across, drag it onto the other library's tab or change its visibility: everything inside it that you own goes along.</p>
</td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top">
<p><b>Recently deleted</b><br>Deleting a note asks nothing: the notice that follows has Undo, as the Finder moves a file to the Trash. A deleted note waits at the foot of its library for 30 days, images and history included, ready to be recovered where it was; each library keeps its own, so a public note is found in the public one. Delete it permanently from there when you are sure. Removing a note from the library never touches a trip’s snapshot of it: that copy belongs to the trip.</p>
</td>
<td width="50%" valign="top"><img src="./docs/deleted.png" alt="Recently deleted: a deleted note in preview, with the date it will be deleted permanently, Recover and Delete Permanently" width="100%"></td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top"><img src="./docs/properties.png" alt="Note properties: three cities, a status and a tag, a checklist at 67 percent, and a link for tickets" width="100%"></td>
<td width="50%" valign="top">
<p><b>Properties</b><br>As in Notion, each note can have up to 30 properties of nine kinds:</p>
<ul>
<li>Text, number, date, URL and checkbox</li>
<li>Select and multi-select, shown as coloured labels, for things like a city or a status</li>
<li>Checklist, with up to 50 items and its progress worked out for you</li>
<li>Last edited, which updates by itself</li>
</ul>
<p>URL properties open in a new tab, and property values are included in search.</p>
</td>
</tr>
</table>

<table>
<tr>
<td width="50%" valign="top"><p><b>🔍 Search</b><br>Search covers wherever you are: all notes from "All Notes", or just one folder once you open it. A note must hold every word you type; ones with it in the title come first, and the rest show the passage that matched.</p></td>
<td width="50%" valign="top"><p><b>↕️ Sorting</b><br>Sort by name, creation date or last change, ascending or descending. Names compare numbers by value, so "Day 2" comes before "Day 10". Your chosen order is remembered for next time.</p></td>
</tr>
<tr>
<td colspan="2" valign="top"><p><b>📥 Bring your notes in, and take them out</b><br>Right-click an empty part of the library to import an Obsidian vault, a folder or a ZIP of Markdown. Its folders come too, front matter becomes properties, links between the notes keep working, and the images and PDFs they use are uploaded with them. Everything lands in a new folder named after what you imported. To take a note elsewhere, right-click it and choose Copy as Markdown: its properties come along as front matter and its links as ordinary <code>[[titles]]</code>.</p></td>
</tr>
</table>

### Sharing

<table>
<tr>
<td width="40%" valign="top"><img src="./docs/sharing.png" alt="The Sharing window of a note: private visibility, four collaborators, and the two trips it is in, one live and one as a snapshot" width="100%"></td>
<td width="60%" valign="top">
<p><b>Editors and viewers</b><br>You can invite people who share a trip with you to a single note or to a whole folder. Editors can change the content with you; viewers can read it.</p>
<p><b>Folder access carries down</b><br>Access given to a folder applies to every note and sub-folder inside it, which makes it easy to share everything about a country or a whole trip at once.</p>
<p><b>Saved together</b><br>Role changes and new people take effect when you save them, and closing the dialog with unsaved changes asks for confirmation first.</p>
</td>
</tr>
</table>

<table>
<tr>
<td width="33%" valign="top"><p><b>🔒 Private by default</b><br>A new note is visible only to you until you invite someone, make it public, or bring it into a trip.</p></td>
<td width="33%" valign="top"><p><b>🌐 Public notes</b><br>A note or folder moved to the public library can be read by everyone signed in to your TREK. Private folders above it become public too, after Fieldnotes names them and asks, but only their names show; what else they hold stays private.</p></td>
<td width="33%" valign="top"><p><b>👤 What only the owner decides</b><br>Editors can change the content. Who can see the note, which folder it is in, and whether it can be shared live with a trip are decided by the owner.</p></td>
</tr>
</table>

### Co-editing

<table>
<tr>
<td width="33%" valign="top"><p><b>One shared document</b><br>When several people open the same note, they edit one shared document. Each person has a colour, and everyone else shows up right in the text as a cursor with their name beside it.</p></td>
<td width="33%" valign="top"><p><b>Changes merge</b><br>Everyone's changes are merged automatically, so nobody has to wait for anyone else and there is no "this note was changed by someone else" conflict. Titles, properties and icons can be edited together as well.</p></td>
<td width="33%" valign="top"><p><b>Connection drops</b><br>If the connection drops briefly, edits are kept locally and synced when it returns. If an editing session stops for any reason, the editor says why, and "Rejoin" continues from the latest version.</p></td>
</tr>
</table>

### Bringing notes into a trip

A note can be brought into any number of trips, each time as a live reference or as a snapshot.

| | Live reference | Snapshot |
|---|---|---|
| What the trip shows | The note's current version | The version from when it was added |
| Your later edits | Appear in the trip | Do not change the snapshot |
| Images | Shown from the original note | Copied into the snapshot |
| After you delete the original | No longer shown | Kept |
| After you leave the trip | Private notes no longer shown | Kept |
| Good for | Guides and checklists you keep updating | Information that should stay exactly as it was, such as details you confirmed before leaving |

<table>
<tr>
<td width="45%" valign="top"><img src="./docs/bring.png" alt="In trips: the note is a live reference in Spring in Yunnan and a snapshot in Seoul Weekend" width="100%"></td>
<td width="55%" valign="top">
<p><b>How to add a note</b><br>Open a note's sharing window and, under "Bring into a trip", choose the trip, an optional day and the sharing mode. A private note someone else shared with you can only be added as a snapshot; sharing it live is the owner's decision. To add several at once, start from the trip's Trip Fieldnotes tab and choose "Add from Library…".</p>
<p><b>In trips</b><br>The same window shows the owner which trips a note has been added to, and jumps straight to that trip's tab. A live reference can be removed from there; a snapshot is the trip's own copy, so it is removed from the trip's page.</p>
<p><b>Linked to a day</b><br>When adding a note, you can pick a day of the trip; the note then shows that day in the trip.</p>
<p><b>Discussed in the trip</b><br>Trip members can comment on a shared note, on the whole note or on a passage they select. Those comments belong to that trip and are not shown in your library.</p>
</td>
</tr>
</table>

<img src="./docs/trip-list.png" alt="A trip's Trip Fieldnotes tab: notes and a trip folder in columns, with a snapshot previewed and pinned to day 5" width="100%">

### AI assistants

An AI assistant connected to TREK can use the `list_trip_notes` tool to read the notes shared with a trip you can access, and answer questions such as "How do we book the train from Kunming to Dali on this trip?". It reads with your permissions, cannot see trips you have no access to, and cannot change anything.

### Other details

<table>
<tr>
<td width="33%" valign="top"><p><b>🌍 Languages</b><br>The interface and error messages follow TREK's language setting, in 28 languages: English, Simplified Chinese, Traditional Chinese, Japanese, Korean, Thai, Vietnamese, Indonesian, German, Spanish, Catalan, French, Italian, Dutch, Brazilian Portuguese, Swedish, Estonian, Hungarian, Czech, Slovak, Polish, Ukrainian, Russian, Greek, Turkish, Azerbaijani, Arabic and Hebrew, with a right-to-left layout for Arabic and Hebrew.</p></td>
<td width="33%" valign="top"><p><b>📝 Nothing lost by leaving</b><br>Notes save as you type, so you can leave one at any moment. A new note you have not saved yet is kept in the browser tab, so it is still there, unsaved, when you come back; closing the tab or logging out clears it. If it cannot be kept, Fieldnotes says so.</p></td>
<td width="33%" valign="top"><p><b>⚠️ Error messages</b><br>When something fails, the reason is shown, such as "A folder with this name already exists here" or "This note changed. Reload before saving.", rather than a status code.</p></td>
</tr>
<tr>
<td width="33%" valign="top"><p><b>🗄️ Where data lives</b><br>Notes, folders and images are stored on your own TREK server, in Fieldnotes' own database, never with a third-party service.</p></td>
<td width="33%" valign="top"><p><b>🌐 Images from other websites</b><br>Images linked from other websites are fetched by your TREK server, so readers' browsers never contact those sites. An image shown more than an hour after it was fetched is fetched again, and while its website is away the last one stays. Images from Wikipedia and GitHub show right away; those from a site not allowed yet say why they cannot load.</p></td>
<td width="33%" valign="top"><p><b>📦 Images in snapshots</b><br>Taking a snapshot copies its images, which then stay as they were. An image from another website that cannot be fetched at that moment is skipped rather than blocking the snapshot, and copied once the trip can show it.</p></td>
</tr>
</table>

## Permissions

Fieldnotes keeps your notes, folders and images to itself and only asks TREK for what the features above need. It always acts as you, so it can never see a trip you are not part of or change one you are not allowed to edit.

| Permission | What it is used for |
|---|---|
| `db:own` | Saving your notes, folders, sharing choices, trip links, snapshots and pasted images. |
| `db:read:trips` | Showing your trips and their days when you add a note to a trip, suggesting people to share with (the members of trips you are on), and reading a trip's places, bookings and stays for the trip items a snapshot shows as cards. It also confirms who you are before a private note of yours is copied into a trip or shared with it again. |
| `db:read:files` | Finding images that come from files attached to a trip, and showing a trip file's name, type and size on its card. |
| `db:read:files:content` | Displaying those images and keeping a copy of them in snapshots. |
| `db:meta` | Checking that you are allowed to edit a trip before you add, remove or arrange its notes. |
| `db:read:users` | Showing who else is editing a note with you. |
| `hook:user-data` | Including your notes when you export your TREK data, and deleting them when your account is deleted. |
| `mcp:tools` | Letting an AI assistant connected to TREK read the notes shared with a trip you can access. TREK shows this as "Publishes AI tools". |
| `http:outbound` | Showing images that a note links from another website, and the title, description and picture of pages shown as mentions, bookmarks or videos. Only the websites in the next row and those an administrator adds are contacted, by the TREK server alone and over HTTPS, and private network addresses are always blocked. A page is read only when someone who can edit the note asks for it; what comes back is kept, up to 16 MB in all. |
| `http:outbound:*.youtube.com` `http:outbound:*.ytimg.com` `http:outbound:*.vimeo.com` `http:outbound:*.vimeocdn.com` `http:outbound:*.douyin.com` `http:outbound:*.tiktok.com` `http:outbound:*.tiktokcdn.com` `http:outbound:*.wikipedia.org` `http:outbound:*.wikimedia.org` `http:outbound:*.github.com` `http:outbound:*.githubassets.com` `http:outbound:*.githubusercontent.com` | The websites allowed from the start: YouTube, Vimeo, Douyin, TikTok, Wikipedia and GitHub, with the hosts their pictures come from. |

## Setup

1. As an administrator, open **Admin → Plugins** in TREK. Find **Fieldnotes** and **Trip Fieldnotes** under **Discover** and install them, or download their ZIP files from the Releases page of each repository and install them with **Upload plugin**.
2. Turn on **Fieldnotes** first and **Trip Fieldnotes** second. New plugins start switched off.
3. Open **Fieldnotes** from the navigation bar and write your first note. To share it with a trip, open the note's **Sharing** window and use **Bring into a trip**.

> [!WARNING]
> Uninstalling Fieldnotes deletes every note, folder and image it stores. Back up TREK before you uninstall it. Updating to a newer release keeps everything.

When you update from 0.3.5 or earlier, TREK turns Fieldnotes off until an administrator approves the websites it now allows from the start. Choose **Approve & turn on** when TREK asks, and only then update Trip Fieldnotes or restart TREK. Should Trip Fieldnotes end up off, turn it on again once Fieldnotes runs.

Notes can show images, titles and covers from YouTube, Vimeo, Douyin (video titles only), TikTok, Wikipedia and GitHub without any setup; a card leaves out a picture over 256 KB. Bilibili and Xiaohongshu do not give titles or covers to a TREK server, so those links are never looked up and their cards show the name you type. A TREK server in the United States may get TikTok covers from `*.tiktokcdn-us.com`, which the card then offers to allow.

To allow another website, open **Admin → Plugins → ⋯ → Allowed hosts** on Fieldnotes and add it as `*.example.com`, which covers the whole site. Where a website is still waiting, the note names what to allow; an administrator who chooses **Allow…** and confirms has it copied and that page opened, then chooses **Retry**. It is the whole site where the address makes clear which that is, and otherwise the exact host, as on shared hosting such as `github.io`. A page's pictures may come from a second website, which the note then names too. Copying an image and pasting it into the note always works without any setup.

## Good to know

- **Who can read my notes?** Only you, until you invite someone, make the note public, or add it to a trip. A live reference is visible to everyone on that trip.
- **Do I need Trip Fieldnotes?** For the full experience, yes. Without it Fieldnotes still brings notes into trips, but no one can read them there, and **Open in Trip Fieldnotes** shows the trip's plan instead.
- **What happens if I leave a trip?** Your private notes that the trip followed as live references are no longer shown there. Snapshots stay, because the trip received them as copies.
- **Where are my notes kept, and can I take them with me?** In Fieldnotes' own database on your TREK server, never with a third-party service. They are included when you export your account data from TREK. To take a single note elsewhere, right-click it and choose Copy as Markdown: its properties and links come along.
- **What does it not do?** There is no offline app and no two-way sync with Obsidian or Notion: importing brings notes in once, and Copy as Markdown takes one note out.

## For developers

The ready-to-install plugin sits at the top of this repository. Its source code and tests are in [`source/`](./source), which also builds Trip Fieldnotes; that is where changes are made.

```bash
cd source
npm ci
npm test         # server, client and translation tests
npm run export   # rebuilds the plugin files here and in the sibling fieldnotes-trip checkout
```

## License

[MIT](./LICENSE)
