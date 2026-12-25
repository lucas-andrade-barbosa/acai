; Included from installer.nsh in the middle of electron-builder's installation, after its last other use of copyFile.
; It ends by copying the whole installer to a folder of the person, for a kind of update that Açaí does not use. That takes
; more than 100 MB, and a program that copies itself is what antivirus programs look for.
!macroundef copyFile
!macro copyFile FROM TO
!macroend
