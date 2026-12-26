import Foundation
import CoreGraphics
import Carbon
// Real macOS key events for the real-click E2E, sent to one process only, so none can land in
// another app. A Hangul input source composes them as it does the person's own keys.
//   mac-keys <pid> <gap ms> <text on a US keyboard>  |  check  |  source [<input source id>]
let us:[Character:CGKeyCode]=["a":0,"s":1,"d":2,"f":3,"h":4,"g":5,"z":6,"x":7,"c":8,"v":9,"b":11,"q":12,"w":13,"e":14,"r":15,"y":16,"t":17,"1":18,"2":19,"3":20,"4":21,"6":22,"5":23,"9":25,"7":26,"8":28,"0":29,"o":31,"u":32,"i":34,"p":35,"l":37,"j":38,"k":40,"n":45,"-":27,"/":44,"m":46," ":49]
func current()->TISInputSource { TISCopyCurrentKeyboardInputSource().takeRetainedValue() }
func id(_ s:TISInputSource)->String { Unmanaged<CFString>.fromOpaque(TISGetInputSourceProperty(s,kTISPropertyInputSourceID)).takeUnretainedValue() as String }
func find(_ n:String)->TISInputSource? { (TISCreateInputSourceList(nil,false).takeRetainedValue() as! [TISInputSource]).first{ id($0)==n } }
let a=CommandLine.arguments
if a[1]=="check" { print("post:",CGPreflightPostEventAccess()," source:",id(current())); for s in TISCreateInputSourceList(nil,false).takeRetainedValue() as! [TISInputSource] { print(" ",id(s)) }; exit(0) }
if a[1]=="source" && a.count==2 { print(id(current())); exit(0) }
if a[1]=="source" { if let s=find(a[2]) { print(TISSelectInputSource(s)); usleep(200000); print(id(current())) } else {print("none")}; exit(0) }
let pid=pid_t(a[1])!, gap=UInt32(a[2])!*1000
let src=CGEventSource(stateID:.privateState)
for ch in a[3] { guard let k=us[ch] else { continue }
  for down in [true,false] { let e=CGEvent(keyboardEventSource:src,virtualKey:k,keyDown:down)!; e.flags=[]; e.postToPid(pid); usleep(2000) }
  usleep(gap) }
