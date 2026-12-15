// Independently review this reader before protected staging. It does not start
// tracing, inspect command lines, launch anything, issue proofs or modify ACLs.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Xml;
public static class NativeProcessTraceReader {
 public sealed class Row {public string eventId{get;set;} public string eventAt{get;set;} public string processId{get;set;} public string parentProcessId{get;set;} public string createTime{get;set;} public string exitTime{get;set;} public string processSequenceNumber{get;set;} public string imageName{get;set;} public string sessionId{get;set;}}
 public sealed class Drive {public string native{get;set;} public string drive{get;set;}}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint QueryDosDevice(string name,StringBuilder target,int max);
 public static Drive[] DeviceMap(){
   var list=new List<Drive>();
   foreach(var d in DriveInfo.GetDrives()){
     string name=d.Name.TrimEnd('\\');if(name.Length!=2||name[1]!=':')continue;
     var text=new StringBuilder(32768);uint result=QueryDosDevice(name,text,text.Capacity);
     if(result==0)throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),"QueryDosDevice "+name);
     string v=text.ToString().Split('\0')[0];if(v.StartsWith("\\Device\\HarddiskVolume",StringComparison.OrdinalIgnoreCase)&&v.IndexOf('\\',8)<0)list.Add(new Drive{native=v,drive=name});
   }
   if(list.Count==0)throw new InvalidDataException("No actual fixed volume map");
   return list.ToArray();
 }
 static string Required(Dictionary<string,string>d,string key){string v;if(!d.TryGetValue(key,out v)||String.IsNullOrWhiteSpace(v))throw new InvalidDataException("Missing native field: "+key);return v.Trim();}
 static string Optional(Dictionary<string,string>d,string key){string v;return d.TryGetValue(key,out v)?v.Trim():"";}
 public static Row[] Read(string file){
   var rows=new List<Row>();
   using(var xr=XmlReader.Create(file,new XmlReaderSettings{DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null})){
     while(xr.Read()){
       if(xr.NodeType!=XmlNodeType.Element||xr.LocalName!="Event")continue;
       var doc=new XmlDocument();doc.XmlResolver=null;using(var sub=xr.ReadSubtree()){doc.Load(sub);}
       var system=doc.SelectSingleNode("//*[local-name()='Event']/*[local-name()='System']");
       if(system==null)throw new InvalidDataException("Missing event System");
       var provider=system.SelectSingleNode("*[local-name()='Provider']");
       if(provider==null)continue;
       var g=provider.Attributes["Guid"];var name=provider.Attributes["Name"];
       bool guidMatch=g!=null&&g.Value.Trim('{','}').Equals("22FB2CD6-0E7B-422B-A0C7-2FAD1FD0E716",StringComparison.OrdinalIgnoreCase);
       bool nameMatch=name!=null&&name.Value.Equals("Microsoft-Windows-Kernel-Process",StringComparison.OrdinalIgnoreCase);
       if(!guidMatch&&!nameMatch)continue;
       if(nameMatch&&g!=null&&!guidMatch)throw new InvalidDataException("Kernel provider GUID mismatch");
       var e=system.SelectSingleNode("*[local-name()='EventID']");if(e==null)throw new InvalidDataException("Missing kernel event ID");
       string kind=e.InnerText.Trim();if(kind!="1"&&kind!="2")continue;
       var tc=system.SelectSingleNode("*[local-name()='TimeCreated']");if(tc==null||tc.Attributes["SystemTime"]==null)throw new InvalidDataException("Missing native event time");
       var d=new Dictionary<string,string>(StringComparer.OrdinalIgnoreCase);
       foreach(XmlNode n in doc.SelectNodes("//*[local-name()='EventData']/*[local-name()='Data']")){
         var a=n.Attributes["Name"];if(a==null)continue;
         if(a.Value.Equals("CommandLine",StringComparison.OrdinalIgnoreCase))continue;
         if(d.ContainsKey(a.Value))throw new InvalidDataException("Duplicate native data field: "+a.Value);
         d.Add(a.Value,n.InnerText);
       }
       bool start=kind=="1";
       rows.Add(new Row{eventId=kind,eventAt=tc.Attributes["SystemTime"].Value,processId=Required(d,"ProcessID"),parentProcessId=start?Required(d,"ParentProcessID"):"",createTime=Required(d,"CreateTime"),exitTime=start?"":Required(d,"ExitTime"),processSequenceNumber=Required(d,"ProcessSequenceNumber"),imageName=start?Required(d,"ImageName"):Optional(d,"ImageName"),sessionId=start?Required(d,"SessionID"):""});
       if(rows.Count>100000)throw new InvalidDataException("Native process row cap exceeded");
     }
   }
   if(rows.Count==0)throw new InvalidDataException("No actual kernel process start/stop rows");
   return rows.ToArray();
 }
}
