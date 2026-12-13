#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <node_api.h>
#include <windows.h>
#include <aclapi.h>
#include <sddl.h>
#include <algorithm>
#include <cstdint>
#include <cstddef>
#include <cstring>
#include <memory>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>
#ifndef _WIN32
#error "Windows-only backend"
#endif
// Native file create/open option values from the Windows NT contract.
constexpr ULONG WS_FILE_OPEN = 0x00000001;
constexpr ULONG WS_FILE_CREATE = 0x00000002;
constexpr ULONG WS_FILE_DIRECTORY_FILE = 0x00000001;
constexpr ULONG WS_FILE_NON_DIRECTORY_FILE = 0x00000040;
constexpr ULONG WS_FILE_SYNCHRONOUS_IO_NONALERT = 0x00000020;
constexpr ULONG WS_FILE_OPEN_REPARSE_POINT = 0x00200000;
struct IoBlock { union { LONG Status; void* Pointer; }; ULONG_PTR Information; };
struct Unicode { USHORT Length, MaximumLength; PWSTR Buffer; };
struct ObjectAttributes { ULONG Length; HANDLE RootDirectory; Unicode* ObjectName; ULONG Attributes; PVOID SecurityDescriptor, SecurityQualityOfService; };
using NtCreateFn=LONG (NTAPI*)(PHANDLE,ACCESS_MASK,ObjectAttributes*,IoBlock*,LARGE_INTEGER*,ULONG,ULONG,ULONG,ULONG,PVOID,ULONG);
using NtSetFn=LONG (NTAPI*)(HANDLE,IoBlock*,PVOID,ULONG,int);
using RtlErrorFn=ULONG (NTAPI*)(LONG);
// A child or staged file owns its entire ancestor chain. Closing a JS token
// revokes that token immediately, but must not unpin ancestors of live children.
struct Pin {
  HANDLE h;
  std::shared_ptr<Pin> parent;
  Pin(HANDLE value,std::shared_ptr<Pin> p):h(value),parent(std::move(p)){}
  Pin(const Pin&)=delete;
  Pin& operator=(const Pin&)=delete;
  ~Pin(){if(h!=INVALID_HANDLE_VALUE)CloseHandle(h);}
};
struct H {
  HANDLE h=INVALID_HANDLE_VALUE;
  bool dir=false,closed=false,attempted=false,published=false,discarded=false;
  std::shared_ptr<Pin> pin;
};
struct E:std::runtime_error{std::string code;E(std::string c,std::string m):std::runtime_error(m),code(std::move(c)){}};
static NtCreateFn NtCreate(){static auto f=reinterpret_cast<NtCreateFn>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"),"NtCreateFile"));if(!f)throw E("ERR_NATIVE_UNAVAILABLE","NtCreateFile unavailable");return f;}
static NtSetFn NtSet(){static auto f=reinterpret_cast<NtSetFn>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"),"NtSetInformationFile"));if(!f)throw E("ERR_NATIVE_UNAVAILABLE","NtSetInformationFile unavailable");return f;}
static DWORD NtErr(LONG s){auto f=reinterpret_cast<RtlErrorFn>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"),"RtlNtStatusToDosError"));return f?f(s):ERROR_GEN_FAILURE;}
static const char* Code(DWORD e){switch(e){case ERROR_FILE_EXISTS:case ERROR_ALREADY_EXISTS:return "EEXIST";case ERROR_SHARING_VIOLATION:case ERROR_LOCK_VIOLATION:return "EBUSY";case ERROR_ACCESS_DENIED:return "EPERM";case ERROR_FILE_NOT_FOUND:case ERROR_PATH_NOT_FOUND:return "ENOENT";case ERROR_DISK_FULL:return "ENOSPC";case ERROR_INVALID_NAME:case ERROR_INVALID_PARAMETER:return "EINVAL";default:return "ERR_STORAGE_IO";}}
static void Throw(napi_env env,const char* code,const std::string& m){napi_value s,e,c;napi_create_string_utf8(env,m.c_str(),m.size(),&s);napi_create_error(env,nullptr,s,&e);napi_create_string_utf8(env,code,NAPI_AUTO_LENGTH,&c);napi_set_named_property(env,e,"code",c);napi_throw(env,e);}
static std::wstring Wide(const std::string& s){int n=MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),(int)s.size(),nullptr,0);if(n<=0)throw E("EINVAL","invalid UTF-8");std::wstring w(n,L'\0');if(MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,s.data(),(int)s.size(),w.data(),n)!=n)throw E("EINVAL","UTF-8 conversion failed");return w;}
static std::string Str(napi_env e,napi_value v){size_t n=0;if(napi_get_value_string_utf8(e,v,nullptr,0,&n)!=napi_ok)throw E("EINVAL","string required");std::string s(n+1,'\0');if(napi_get_value_string_utf8(e,v,s.data(),n+1,&n)!=napi_ok)throw E("EINVAL","invalid string");s.resize(n);return s;}
static std::vector<napi_value> Args(napi_env e,napi_callback_info i,size_t n){std::vector<napi_value>a(n);size_t c=n;if(napi_get_cb_info(e,i,&c,a.data(),nullptr,nullptr)!=napi_ok||c!=n)throw E("EINVAL","invalid argument count");return a;}
static H* Handle(napi_env e,napi_value v){napi_valuetype t;if(napi_typeof(e,v,&t)!=napi_ok||t!=napi_external)throw E("EINVAL","native handle required");H*h=nullptr;if(napi_get_value_external(e,v,(void**)&h)!=napi_ok||!h||h->closed||h->h==INVALID_HANDLE_VALUE)throw E("ERR_HANDLE_CLOSED","handle closed");return h;}
static void Final(napi_env,void*p,void*){delete static_cast<H*>(p);}
static napi_value External(napi_env e,H*h){napi_value v;if(napi_create_external(e,h,Final,nullptr,&v)!=napi_ok){delete h;throw E("ERR_NAPI","external allocation failed");}return v;}
static std::shared_ptr<Pin> Adopt(HANDLE h,std::shared_ptr<Pin> parent={}){
  try{return std::make_shared<Pin>(h,std::move(parent));}
  catch(...){CloseHandle(h);throw;}
}
static napi_value Wrap(napi_env e,std::shared_ptr<Pin> pin,bool dir){
  auto*x=new H();x->h=pin->h;x->dir=dir;x->pin=std::move(pin);return External(e,x);
}
static void Name(const std::wstring&n){
  if(n.empty()||n.size()>120||n==L"."||n==L".."||n.back()==L'.'||n.back()==L' ')
    throw E("EINVAL","one bounded unambiguous path component required");
  for(auto c:n)if(c<32||c==L'\\'||c==L'/'||c==L':'||c==L'*'||c==L'?'||c==L'"'||c==L'<'||c==L'>'||c==L'|')
    throw E("EINVAL","invalid relative path component");
}
static BY_HANDLE_FILE_INFORMATION Info(HANDLE h){BY_HANDLE_FILE_INFORMATION i{};if(!GetFileInformationByHandle(h,&i))throw E(Code(GetLastError()),"GetFileInformationByHandle failed");return i;}
static bool IsDir(const BY_HANDLE_FILE_INFORMATION&i){return (i.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)!=0;}
static bool IsRp(const BY_HANDLE_FILE_INFORMATION&i){return (i.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT)!=0;}
static uint64_t Size(const BY_HANDLE_FILE_INFORMATION&i){return ((uint64_t)i.nFileSizeHigh<<32)|i.nFileSizeLow;}
static uint64_t Index(const BY_HANDLE_FILE_INFORMATION&i){return ((uint64_t)i.nFileIndexHigh<<32)|i.nFileIndexLow;}
static uint64_t Ft(const FILETIME&t){return ((uint64_t)t.dwHighDateTime<<32)|t.dwLowDateTime;}
static std::string U(uint64_t x){return std::to_string(x);}
static void DirFacts(HANDLE h){auto i=Info(h);if(!IsDir(i)||IsRp(i))throw E("ERR_UNSAFE_ENTRY","not an ordinary directory");}
static void FileFacts(HANDLE h,uint64_t size,bool one){auto i=Info(h);if(IsDir(i)||IsRp(i)||(one&&i.nNumberOfLinks!=1)||Size(i)!=size)throw E("ERR_UNSAFE_ENTRY","unexpected file identity/type/size/link count");}
static HANDLE Relative(HANDLE parent,const std::wstring&name,ACCESS_MASK access,ULONG share,ULONG disp,ULONG opts,ULONG attrs,PVOID security=nullptr){Name(name);Unicode u{(USHORT)(name.size()*2),(USHORT)(name.size()*2+2),const_cast<PWSTR>(name.c_str())};ObjectAttributes oa{};oa.Length=sizeof(oa);oa.RootDirectory=parent;oa.ObjectName=&u;oa.Attributes=0x40;oa.SecurityDescriptor=security;IoBlock io{};HANDLE h=INVALID_HANDLE_VALUE;LONG s=NtCreate()(&h,access,&oa,&io,nullptr,attrs,share,disp,opts,nullptr,0);if(s<0){DWORD er=NtErr(s);if(h&&h!=INVALID_HANDLE_VALUE)CloseHandle(h);throw E(Code(er),"relative NtCreateFile failed (Win32 "+std::to_string(er)+")");}return h;}
// Only the local drive root is opened by absolute name. Every later component
// is opened relative to the preceding held directory handle, including the
// project root itself. Reject aliases/reparse objects instead of following them.
static void CheckPath(HANDLE h,const std::wstring& expected){
  std::vector<wchar_t> buf(32768);
  DWORD n=GetFinalPathNameByHandleW(h,buf.data(),static_cast<DWORD>(buf.size()),FILE_NAME_NORMALIZED|VOLUME_NAME_DOS);
  if(!n||n>=buf.size())throw E("ERR_UNSAFE_ENTRY","cannot confirm directory path");
  std::wstring full=L"\\\\?\\"+expected;
  if(CompareStringOrdinal(buf.data(),static_cast<int>(n),full.data(),static_cast<int>(full.size()),TRUE)!=CSTR_EQUAL)
    throw E("ERR_UNSAFE_ENTRY","directory path alias or unexpected canonical prefix");
}
static std::shared_ptr<Pin> OpenRoot(const std::wstring&path){
    if(path.size()<3||path.size()>32760||
       !((path[0]>=L'A'&&path[0]<=L'Z')||(path[0]>=L'a'&&path[0]<=L'z'))||
       path[1]!=L':'||path[2]!=L'\\'||(path.size()>3&&path.back()==L'\\'))
      throw E("EINVAL","canonical local drive path required");
    std::vector<std::wstring> parts;
    for(size_t start=3;start<path.size();){
      size_t end=path.find(L'\\',start);
      if(end==std::wstring::npos)end=path.size();
      auto part=path.substr(start,end-start);Name(part);parts.push_back(std::move(part));start=end+1;
    }
    if(parts.size()>128)throw E("EINVAL","directory chain too deep");
    std::wstring prefix=path.substr(0,3);
    if(GetDriveTypeW(prefix.c_str())!=DRIVE_FIXED)throw E("ERR_UNSAFE_ENTRY","local fixed volume required");
    constexpr ACCESS_MASK ancestorAccess=SYNCHRONIZE|FILE_LIST_DIRECTORY|FILE_TRAVERSE|FILE_READ_ATTRIBUTES;
    constexpr ACCESS_MASK leafAccess=ancestorAccess|FILE_ADD_FILE|FILE_ADD_SUBDIRECTORY;
    HANDLE root=CreateFileW(prefix.c_str(),parts.empty()?leafAccess:ancestorAccess,FILE_SHARE_READ|FILE_SHARE_WRITE,
      nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
    if(root==INVALID_HANDLE_VALUE)throw E(Code(GetLastError()),"open drive root failed");
    auto pin=Adopt(root);DirFacts(pin->h);CheckPath(pin->h,prefix);
    for(size_t j=0;j<parts.size();j++){
      HANDLE h=Relative(pin->h,parts[j],j+1==parts.size()?leafAccess:ancestorAccess,
        FILE_SHARE_READ|FILE_SHARE_WRITE,WS_FILE_OPEN,
        WS_FILE_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,0);
      auto next=Adopt(h,pin);DirFacts(next->h);
      if(prefix.back()!=L'\\')prefix+=L'\\';prefix+=parts[j];CheckPath(next->h,prefix);
      pin=std::move(next);
    }
    return pin;
}

// Diagnostic-only addon. No AI/session exports and no generic relative delete.
// The owning Store's exact lock receipt is pinned against write/delete for the
// lifetime of this port. All diagnostic operations use held directory handles.
constexpr size_t SEGMENT_MAX=256*1024;
constexpr wchar_t DIR_NAME[]=L"diagnostics-v1";
constexpr wchar_t OWNER_NAME[]=L"owner-v1";
struct LocalMem { HLOCAL p=nullptr; ~LocalMem(){if(p)LocalFree(p);} };
struct PrivateAcl {
 std::vector<unsigned char> user,system;
 LocalMem descriptor;
 bool same=false;
 PrivateAcl(){
  HANDLE token=nullptr;
  if(!OpenProcessToken(GetCurrentProcess(),TOKEN_QUERY,&token))throw E("EPERM","cannot confirm process owner");
  auto pin=Adopt(token);
  DWORD size=0;GetTokenInformation(token,TokenUser,nullptr,0,&size);
  if(!size||size>65536)throw E("EPERM","cannot confirm process owner");
  std::vector<unsigned char> data(size);
  if(!GetTokenInformation(token,TokenUser,data.data(),size,&size))throw E("EPERM","cannot confirm process owner");
  auto sid=reinterpret_cast<TOKEN_USER*>(data.data())->User.Sid;
  user.resize(GetLengthSid(sid));if(!CopySid((DWORD)user.size(),user.data(),sid))throw E("EPERM","owner copy failed");
  DWORD sy=SECURITY_MAX_SID_SIZE;system.resize(sy);
  if(!CreateWellKnownSid(WinLocalSystemSid,nullptr,system.data(),&sy))throw E("EPERM","system SID unavailable");
  same=EqualSid(user.data(),system.data())!=FALSE;
  LPWSTR text=nullptr;if(!ConvertSidToStringSidW(user.data(),&text))throw E("EPERM","SID conversion failed");
  LocalMem ownerText;ownerText.p=text;
  std::wstring s=L"O:"+std::wstring(text)+L"D:P(A;;FA;;;"+std::wstring(text)+L")";
  if(!same)s+=L"(A;;FA;;;SY)";
  PSECURITY_DESCRIPTOR sd=nullptr;
  if(!ConvertStringSecurityDescriptorToSecurityDescriptorW(s.c_str(),SDDL_REVISION_1,&sd,nullptr))throw E("EPERM","private ACL unavailable");
  descriptor.p=sd;
 }
 void check(HANDLE h){
  PSID owner=nullptr;PACL acl=nullptr;PSECURITY_DESCRIPTOR sd=nullptr;
  DWORD rc=GetSecurityInfo(h,SE_FILE_OBJECT,OWNER_SECURITY_INFORMATION|DACL_SECURITY_INFORMATION,&owner,nullptr,&acl,nullptr,&sd);
  LocalMem mem;mem.p=sd;
  SECURITY_DESCRIPTOR_CONTROL control=0;DWORD rev=0;
  if(rc!=ERROR_SUCCESS||!sd||!owner||!acl||!EqualSid(owner,user.data())||
     !GetSecurityDescriptorControl(sd,&control,&rev)||!(control&SE_DACL_PROTECTED)||
     acl->AceCount!=(same?1:2))throw E("EPERM","diagnostic ownership or ACL not confirmed");
  bool u=false,s=false;
  for(DWORD i=0;i<acl->AceCount;i++){
   void* raw=nullptr;if(!GetAce(acl,i,&raw)||!raw)throw E("EPERM","invalid ACL");
   auto* ace=static_cast<ACCESS_ALLOWED_ACE*>(raw);
   if(ace->Header.AceType!=ACCESS_ALLOWED_ACE_TYPE||ace->Header.AceFlags!=0||ace->Mask!=FILE_ALL_ACCESS)throw E("EPERM","nonprivate ACL");
   PSID who=&ace->SidStart;
   if(EqualSid(who,user.data())&&!u)u=true;
   else if(!same&&EqualSid(who,system.data())&&!s)s=true;
   else throw E("EPERM","unexpected ACL principal");
  }
  if(!u||(!same&&!s))throw E("EPERM","private ACL not confirmed");
 }
};
static std::string Identity(HANDLE h){auto i=Info(h);return U(i.dwVolumeSerialNumber)+":"+U(Index(i))+":"+U(Ft(i.ftCreationTime));}
static std::vector<unsigned char> ReadBound(HANDLE h,size_t max){
 auto before=Info(h);auto size=Size(before);FileFacts(h,size,true);
 if(size>max)throw E("ERR_SIZE_LIMIT","diagnostic file exceeds bound");
 LARGE_INTEGER zero{};if(!SetFilePointerEx(h,zero,nullptr,FILE_BEGIN))throw E("ERR_STORAGE_IO","seek failed");
 std::vector<unsigned char> b((size_t)size);DWORD n=0;
 if(size&&(!ReadFile(h,b.data(),(DWORD)size,&n,nullptr)||n!=size))throw E("ERR_STORAGE_IO","diagnostic short read");
 auto after=Info(h);FileFacts(h,size,true);
 if(before.dwVolumeSerialNumber!=after.dwVolumeSerialNumber||Index(before)!=Index(after)||Ft(before.ftCreationTime)!=Ft(after.ftCreationTime))throw E("ERR_UNSAFE_ENTRY","file identity changed");
 return b;
}
static std::string AsText(const std::vector<unsigned char>&b){return std::string(b.begin(),b.end());}
static void WriteBound(HANDLE h,const unsigned char*data,size_t size){
 if(!size||size>SEGMENT_MAX)throw E("ERR_SIZE_LIMIT","invalid diagnostic bytes");
 FileFacts(h,0,true);DWORD n=0;
 if(!WriteFile(h,data,(DWORD)size,&n,nullptr)||n!=size||!FlushFileBuffers(h))throw E("ERR_STORAGE_IO","diagnostic write or flush failed");
 FileFacts(h,size,true);
}
static bool Uuid(const std::wstring&s){
 if(s.size()!=36||s[14]!=L'4'||std::wstring(L"89ab").find(s[19])==std::wstring::npos)return false;
 for(size_t i=0;i<s.size();i++){auto c=s[i];if(i==8||i==13||i==18||i==23){if(c!=L'-')return false;}else if(!((c>=L'0'&&c<=L'9')||(c>=L'a'&&c<=L'f')))return false;}
 return true;
}
static bool SegmentName(const std::wstring&s){
 return (s.size()==55&&s.substr(0,13)==L"diag-segment-"&&s.substr(49)==L".jsonl"&&Uuid(s.substr(13,36)))||
        (s.size()==51&&s.substr(0,11)==L"diag-stage-"&&s.substr(47)==L".tmp"&&Uuid(s.substr(11,36)));
}
struct History {
 PrivateAcl acl;
 std::shared_ptr<Pin> root,lock,dir;
 std::string receipt,owner,lockId,dirId;
 bool closed=false;
 explicit History(const std::wstring&path,const std::string&expected):receipt(expected){
  if(receipt.empty()||receipt.size()>4096)throw E("EINVAL","invalid Store lock receipt");
  root=OpenRoot(path);
  lock=Adopt(Relative(root->h,L"workspace.lock",GENERIC_READ|SYNCHRONIZE,FILE_SHARE_READ,WS_FILE_OPEN,
    WS_FILE_NON_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,0),root);
  lockId=Identity(lock->h);
  if(AsText(ReadBound(lock->h,4096))!=receipt)throw E("EPERM","Store lock not owned");
  constexpr ACCESS_MASK access=SYNCHRONIZE|FILE_LIST_DIRECTORY|FILE_ADD_FILE|FILE_TRAVERSE|FILE_READ_ATTRIBUTES|READ_CONTROL;
  bool created=false;
  try{dir=Adopt(Relative(root->h,DIR_NAME,access,FILE_SHARE_READ|FILE_SHARE_WRITE,WS_FILE_OPEN,WS_FILE_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,0),root);}
  catch(const E&x){if(x.code!="ENOENT")throw;dir=Adopt(Relative(root->h,DIR_NAME,access,FILE_SHARE_READ|FILE_SHARE_WRITE,WS_FILE_CREATE,
    WS_FILE_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,FILE_ATTRIBUTE_DIRECTORY,acl.descriptor.p),root);created=true;}
  DirFacts(dir->h);acl.check(dir->h);dirId=Identity(dir->h);
  owner="WS_DIAGNOSTIC_OWNER_V1\n"+Identity(root->h)+"\n"+dirId+"\n";
  if(created){auto f=create(OWNER_NAME);WriteBound(f->h,reinterpret_cast<const unsigned char*>(owner.data()),owner.size());acl.check(f->h);}
  check();
 }
 std::shared_ptr<Pin> create(const std::wstring&name){
  auto f=Adopt(Relative(dir->h,name,GENERIC_WRITE|GENERIC_READ|DELETE|READ_CONTROL|SYNCHRONIZE,0,WS_FILE_CREATE,
    WS_FILE_NON_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,FILE_ATTRIBUTE_NORMAL,acl.descriptor.p),dir);
  acl.check(f->h);FileFacts(f->h,0,true);return f;
 }
 std::shared_ptr<Pin> open(const std::wstring&name,bool deleting=false){
  auto f=Adopt(Relative(dir->h,name,GENERIC_READ|READ_CONTROL|SYNCHRONIZE|(deleting?DELETE:0),deleting?0:FILE_SHARE_READ,WS_FILE_OPEN,
    WS_FILE_NON_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,0),dir);
  auto i=Info(f->h);FileFacts(f->h,Size(i),true);acl.check(f->h);return f;
 }
 void check(){
  if(closed||!dir||!lock)throw E("ERR_HANDLE_CLOSED","diagnostic port closed");
  DirFacts(root->h);DirFacts(dir->h);acl.check(dir->h);
  if(Identity(lock->h)!=lockId||AsText(ReadBound(lock->h,4096))!=receipt||Identity(dir->h)!=dirId)throw E("EPERM","diagnostic ownership lost");
  auto f=open(OWNER_NAME);
  if(AsText(ReadBound(f->h,512))!=owner)throw E("EPERM","diagnostic owner marker mismatch");
 }
 void close(){closed=true;dir.reset();lock.reset();root.reset();}
};
static History* Hist(napi_env e,napi_value v){napi_valuetype t;History*h=nullptr;if(napi_typeof(e,v,&t)!=napi_ok||t!=napi_external||napi_get_value_external(e,v,(void**)&h)!=napi_ok||!h||h->closed)throw E("ERR_HANDLE_CLOSED","diagnostic port closed");return h;}
static void FinalHistory(napi_env,void*p,void*){delete static_cast<History*>(p);}
static napi_value OpenHistory(napi_env e,napi_callback_info i){try{auto a=Args(e,i,2);auto h=std::make_unique<History>(Wide(Str(e,a[0])),Str(e,a[1]));napi_value out;if(napi_create_external(e,h.get(),FinalHistory,nullptr,&out)!=napi_ok)throw E("ERR_NAPI","port allocation failed");h.release();return out;}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","diagnostic native error");return nullptr;}}
static napi_value ListHistory(napi_env e,napi_callback_info i){try{
 auto a=Args(e,i,1);auto*h=Hist(e,a[0]);h->check();std::vector<uint64_t> buf(8192);napi_value out;napi_create_array(e,&out);uint32_t count=0;bool first=true;
 for(unsigned batch=0;batch<16;batch++){
  auto cls=first?FileIdBothDirectoryRestartInfo:FileIdBothDirectoryInfo;first=false;
  if(!GetFileInformationByHandleEx(h->dir->h,cls,buf.data(),(DWORD)(buf.size()*sizeof(uint64_t)))){
   if(GetLastError()==ERROR_NO_MORE_FILES){h->check();return out;}throw E("ERR_STORAGE_IO","diagnostic enumeration failed");}
  auto*base=reinterpret_cast<unsigned char*>(buf.data());size_t cap=buf.size()*sizeof(uint64_t),offset=0;
  while(true){
   const size_t header=offsetof(FILE_ID_BOTH_DIR_INFO,FileName);
   if(offset>cap||cap-offset<header)throw E("ERR_STORAGE_IO","invalid directory record");
   auto*row=reinterpret_cast<FILE_ID_BOTH_DIR_INFO*>(base+offset);size_t len=row->FileNameLength;
   if(!len||len%sizeof(wchar_t)||len>512||len>cap-offset-header)throw E("ERR_STORAGE_IO","invalid directory name");
   std::wstring name(row->FileName,len/sizeof(wchar_t));
   if(name!=L"."&&name!=L".."&&name!=OWNER_NAME){
    if(count>=141||!SegmentName(name))throw E("ERR_UNSAFE_ENTRY","unknown diagnostic inventory");
    napi_value v;if(napi_create_string_utf16(e,reinterpret_cast<const char16_t*>(name.data()),name.size(),&v)!=napi_ok||napi_set_element(e,out,count++,v)!=napi_ok)throw E("ERR_NAPI","inventory allocation failed");
   }
   if(!row->NextEntryOffset)break;
   if(row->NextEntryOffset<header+len||row->NextEntryOffset>cap-offset||row->NextEntryOffset%alignof(FILE_ID_BOTH_DIR_INFO))throw E("ERR_STORAGE_IO","invalid directory offset");
   offset+=row->NextEntryOffset;
  }
 }
 throw E("ERR_SIZE_LIMIT","diagnostic inventory limit");
}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","diagnostic native error");return nullptr;}}
static napi_value ReadHistory(napi_env e,napi_callback_info i){try{
 auto a=Args(e,i,2);auto*h=Hist(e,a[0]);h->check();auto name=Wide(Str(e,a[1]));if(!SegmentName(name))throw E("EINVAL","invalid diagnostic name");auto f=h->open(name);auto bytes=ReadBound(f->h,SEGMENT_MAX);h->acl.check(f->h);
 auto id=Identity(f->h);napi_value out,b,v;napi_create_object(e,&out);
 if(napi_create_buffer_copy(e,bytes.size(),bytes.data(),nullptr,&b)!=napi_ok||napi_create_string_utf8(e,id.c_str(),id.size(),&v)!=napi_ok)throw E("ERR_NAPI","read allocation failed");
 napi_set_named_property(e,out,"bytes",b);napi_set_named_property(e,out,"identity",v);return out;
}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","diagnostic native error");return nullptr;}}
static std::pair<unsigned char*,size_t> Bytes(napi_env e,napi_value v){bool b=false;void*data=nullptr;size_t size=0;if(napi_is_buffer(e,v,&b)!=napi_ok||!b||napi_get_buffer_info(e,v,&data,&size)!=napi_ok||size>SEGMENT_MAX)throw E("EINVAL","bounded Buffer required");return {static_cast<unsigned char*>(data),size};}
static void PublishRelative(HANDLE dir,HANDLE file,const std::wstring&name){
 Name(name);std::vector<unsigned char> n(name.size()*2);memcpy(n.data(),name.data(),n.size());size_t ro=sizeof(void*),lo=2*sizeof(void*),no=lo+sizeof(ULONG);std::vector<unsigned char> buf(no+n.size(),0);ULONG nl=(ULONG)n.size();memcpy(buf.data()+ro,&dir,sizeof(dir));memcpy(buf.data()+lo,&nl,sizeof(nl));memcpy(buf.data()+no,n.data(),n.size());IoBlock io{};LONG s=NtSet()(file,&io,buf.data(),(ULONG)buf.size(),10);if(s<0)throw E(Code(NtErr(s)),"diagnostic no-replace publication failed");
}
static napi_value PublishHistory(napi_env e,napi_callback_info i){try{
 auto a=Args(e,i,3);auto*h=Hist(e,a[0]);h->check();auto id=Wide(Str(e,a[1]));if(!Uuid(id))throw E("EINVAL","invalid segment id");auto [data,size]=Bytes(e,a[2]);if(!size)throw E("EINVAL","empty segment");
 auto f=h->create(L"diag-stage-"+id+L".tmp");WriteBound(f->h,data,size);h->check();PublishRelative(h->dir->h,f->h,L"diag-segment-"+id+L".jsonl");FileFacts(f->h,size,true);h->acl.check(f->h);f.reset();
 auto confirmed=h->open(L"diag-segment-"+id+L".jsonl");auto got=ReadBound(confirmed->h,SEGMENT_MAX);if(got.size()!=size||memcmp(got.data(),data,size)!=0)throw E("ERR_STORAGE_IO","publication unconfirmed");
 napi_value out;napi_get_boolean(e,true,&out);return out;
}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","diagnostic native error");return nullptr;}}
static napi_value RemoveHistory(napi_env e,napi_callback_info i){try{
 auto a=Args(e,i,4);auto*h=Hist(e,a[0]);h->check();auto name=Wide(Str(e,a[1]));if(!SegmentName(name))throw E("EINVAL","invalid diagnostic name");auto identity=Str(e,a[2]);auto[data,size]=Bytes(e,a[3]);auto f=h->open(name,true);auto got=ReadBound(f->h,SEGMENT_MAX);
 if(Identity(f->h)!=identity||got.size()!=size||(size&&memcmp(got.data(),data,size)!=0))throw E("ERR_UNSAFE_ENTRY","diagnostic file changed before removal");
 h->check();h->acl.check(f->h);FileFacts(f->h,size,true);FILE_DISPOSITION_INFO disposition{};disposition.DeleteFile=TRUE;
 if(!SetFileInformationByHandle(f->h,FileDispositionInfo,&disposition,sizeof(disposition)))throw E(Code(GetLastError()),"verified diagnostic removal failed");f.reset();
 try{auto unexpected=h->open(name);throw E("ERR_UNSAFE_ENTRY","removal unconfirmed");}catch(const E&x){if(x.code!="ENOENT")throw;}
 napi_value out;napi_get_boolean(e,true,&out);return out;
}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","diagnostic native error");return nullptr;}}
static napi_value CloseHistory(napi_env e,napi_callback_info i){try{auto a=Args(e,i,1);auto*h=Hist(e,a[0]);h->close();napi_value out;napi_get_boolean(e,true,&out);return out;}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","diagnostic native error");return nullptr;}}
static napi_value InitHistory(napi_env e,napi_value exports){napi_property_descriptor p[]={{"openHistory",0,OpenHistory,0,0,0,napi_default,0},{"list",0,ListHistory,0,0,0,napi_default,0},{"read",0,ReadHistory,0,0,0,napi_default,0},{"publish",0,PublishHistory,0,0,0,napi_default,0},{"removeVerified",0,RemoveHistory,0,0,0,napi_default,0},{"close",0,CloseHistory,0,0,0,napi_default,0}};napi_define_properties(e,exports,sizeof(p)/sizeof(p[0]),p);return exports;}
NAPI_MODULE(NODE_GYP_MODULE_NAME,InitHistory)
