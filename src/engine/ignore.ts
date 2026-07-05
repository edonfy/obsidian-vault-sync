/**
 * Builds a selective-sync filter from user settings text.
 * Folders: one per line, matched as whole path segments from the vault root.
 * Extensions: comma or newline separated, leading dot optional.
 */
export function buildIgnoreFilter(
	foldersText: string,
	extensionsText: string
): ((path: string) => boolean) | undefined {
	const folders = foldersText
		.split(/\r?\n/)
		.map((s) => s.trim().replace(/^\/+|\/+$/g, ""))
		.filter(Boolean);
	const extensions = extensionsText
		.split(/[,\r\n]/)
		.map((s) => s.trim().toLowerCase().replace(/^\./, ""))
		.filter(Boolean);

	if (folders.length === 0 && extensions.length === 0) return undefined;

	return (path: string) => {
		for (const folder of folders) {
			if (path === folder || path.startsWith(folder + "/")) return true;
		}
		if (extensions.length) {
			const slash = path.lastIndexOf("/");
			const name = slash === -1 ? path : path.slice(slash + 1);
			const dot = name.lastIndexOf(".");
			if (dot > 0 && extensions.includes(name.slice(dot + 1).toLowerCase())) return true;
		}
		return false;
	};
}
