-- Accept All or Reject All on one staged document, then Save As a new .docx.
-- usage: osascript apply.applescript <input.docx> <accept|reject> <output.docx> <timeoutSeconds>
-- Both paths must be absolute and inside Word's container, so Word never asks for file access.
-- Closes only the documents at these two paths; never quits Word.
-- A document is named, never counted: `document 3` is another document as soon as someone closes
-- a window. word.mjs gives every staged file a name that no other document has.
on run argv
	set inPath to item 1 of argv
	set mode to item 2 of argv
	set outPath to item 3 of argv
	set waitSeconds to (item 4 of argv) as integer
	set inName to my fileName(inPath)
	with timeout of waitSeconds seconds
		tell application "Microsoft Word"
			open (POSIX file inPath)
			set isOpen to false
			repeat 80 times
				try
					if (posix full name of document inName) is inPath then set isOpen to true
				end try
				if isOpen then exit repeat
				delay 0.25
			end repeat
			if not isOpen then return "NOT FOUND"
			try
				if mode is "accept" then
					accept all revisions document inName
				else
					reject all revisions document inName
				end if
				save as document inName file name outPath file format format document
			on error errMsg number errNum
				my closePaths({inPath, outPath})
				error errMsg number errNum
			end try
		end tell
		my closePaths({inPath, outPath})
	end timeout
	return "OK"
end run

on closePaths(paths)
	repeat with p in paths
		set docPath to p as text
		set docName to my fileName(docPath)
		tell application "Microsoft Word"
			try
				if (posix full name of document docName) is docPath then close document docName saving no
			end try
		end tell
	end repeat
end closePaths

on fileName(p)
	set AppleScript's text item delimiters to "/"
	set n to last text item of p
	set AppleScript's text item delimiters to ""
	return n
end fileName
