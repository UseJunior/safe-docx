-- Close, without saving, every open Word document under one oracle run directory.
-- usage: osascript close-run.applescript <runDir/>
-- Other documents (including other agents' and the user's) are left alone; Word is never quit.
-- The list is only read by position. A document is closed by its name, which no other document
-- has (see word.mjs), so a window that someone closes meanwhile cannot shift the close to another.
on run argv
	set prefix to item 1 of argv
	set closed to 0
	with timeout of 30 seconds
		tell application "Microsoft Word"
			repeat with i from (count documents) to 1 by -1
				try
					set docPath to posix full name of document i
					if docPath starts with prefix then
						set docName to my fileName(docPath)
						close document docName saving no
						set closed to closed + 1
					end if
				end try
			end repeat
		end tell
	end timeout
	return closed as text
end run

on fileName(p)
	set AppleScript's text item delimiters to "/"
	set n to last text item of p
	set AppleScript's text item delimiters to ""
	return n
end fileName
