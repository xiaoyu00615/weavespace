#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <node_api.h>
#include <windows.h>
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
static HANDLE Relative(HANDLE parent,const std::wstring&name,ACCESS_MASK access,ULONG share,ULONG disp,ULONG opts,ULONG attrs){Name(name);Unicode u{(USHORT)(name.size()*2),(USHORT)(name.size()*2+2),const_cast<PWSTR>(name.c_str())};ObjectAttributes oa{};oa.Length=sizeof(oa);oa.RootDirectory=parent;oa.ObjectName=&u;oa.Attributes=0x40;IoBlock io{};HANDLE h=INVALID_HANDLE_VALUE;LONG s=NtCreate()(&h,access,&oa,&io,nullptr,attrs,share,disp,opts,nullptr,0);if(s<0){DWORD er=NtErr(s);if(h&&h!=INVALID_HANDLE_VALUE)CloseHandle(h);throw E(Code(er),"relative NtCreateFile failed (Win32 "+std::to_string(er)+")");}return h;}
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
static napi_value OpenDir(napi_env e,napi_callback_info i){
  try{
    auto a=Args(e,i,1);auto path=Wide(Str(e,a[0]));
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
    constexpr ACCESS_MASK leafAccess=ancestorAccess|FILE_ADD_FILE;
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
    return Wrap(e,std::move(pin),true);
  }catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}
}
static napi_value OpenChild(napi_env e,napi_callback_info i){try{auto a=Args(e,i,2);auto*p=Handle(e,a[0]);if(!p->dir)throw E("EINVAL","parent must be directory");auto n=Wide(Str(e,a[1]));HANDLE h=Relative(p->h,n,0x00100083,3,WS_FILE_OPEN,WS_FILE_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,0);auto pin=Adopt(h,p->pin);DirFacts(pin->h);return Wrap(e,std::move(pin),true);}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}}
// Exclusive creation; never adopt an existing directory and never delete an
// ambiguous result. The held parent and returned child bind the new identity.
static napi_value CreateDirRel(napi_env e,napi_callback_info i){
  try{
    auto a=Args(e,i,2);auto*p=Handle(e,a[0]);
    if(!p->dir)throw E("EINVAL","parent must be directory");
    DirFacts(p->h);
    auto n=Wide(Str(e,a[1]));Name(n);
    constexpr ACCESS_MASK access=SYNCHRONIZE|FILE_LIST_DIRECTORY|FILE_ADD_FILE|FILE_ADD_SUBDIRECTORY|FILE_TRAVERSE|FILE_READ_ATTRIBUTES;
    HANDLE h=Relative(p->h,n,access,FILE_SHARE_READ|FILE_SHARE_WRITE,WS_FILE_CREATE,
      WS_FILE_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,FILE_ATTRIBUTE_NORMAL);
    auto pin=Adopt(h,p->pin);DirFacts(pin->h);
    return Wrap(e,std::move(pin),true);
  }catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}
   catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}
}
static napi_value CreateFileRel(napi_env e,napi_callback_info i){try{auto a=Args(e,i,3);auto*p=Handle(e,a[0]);if(!p->dir)throw E("EINVAL","parent must be directory");auto n=Wide(Str(e,a[1]));Name(n);bool b=false;if(napi_is_buffer(e,a[2],&b)!=napi_ok||!b)throw E("EINVAL","Buffer required");void*d=nullptr;size_t len=0;if(napi_get_buffer_info(e,a[2],&d,&len)!=napi_ok||!len||len>409600)throw E("EINVAL","bytes must be 1..409600");HANDLE h=Relative(p->h,n,0x40110080,0,WS_FILE_CREATE,WS_FILE_NON_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,FILE_ATTRIBUTE_NORMAL);try{FileFacts(h,0,true);DWORD w=0;if(!WriteFile(h,d,(DWORD)len,&w,nullptr)||w!=len)throw E(Code(GetLastError()),"WriteFile failed/short");if(!FlushFileBuffers(h))throw E(Code(GetLastError()),"FlushFileBuffers failed");FileFacts(h,len,true);}catch(...){FILE_DISPOSITION_INFO di{};di.DeleteFile=TRUE;SetFileInformationByHandle(h,FileDispositionInfo,&di,sizeof(di));CloseHandle(h);throw;}return Wrap(e,Adopt(h,p->pin),false);}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}}
static napi_value Publish(napi_env e,napi_callback_info i){try{auto a=Args(e,i,3);auto*p=Handle(e,a[0]);auto*f=Handle(e,a[1]);if(!p->dir||f->dir||f->pin->parent.get()!=p->pin.get())throw E("EINVAL","file not staged in this exact parent handle");if(f->attempted||f->published||f->discarded)throw E("ERR_TRANSACTION_STATE","publication is single-attempt");auto n=Wide(Str(e,a[2]));Name(n);auto before=Info(f->h);FileFacts(f->h,Size(before),true);f->attempted=true;std::vector<unsigned char>name(n.size()*2);memcpy(name.data(),n.data(),name.size());size_t ro=sizeof(void*),lo=2*sizeof(void*),no=lo+sizeof(ULONG),total=no+name.size();std::vector<unsigned char>buf(total,0);HANDLE root=p->h;ULONG nl=(ULONG)name.size();memcpy(buf.data()+ro,&root,sizeof(root));memcpy(buf.data()+lo,&nl,sizeof(nl));memcpy(buf.data()+no,name.data(),name.size());IoBlock io{};LONG s=NtSet()(f->h,&io,buf.data(),(ULONG)buf.size(),10);if(s<0){DWORD er=NtErr(s);throw E(Code(er),"no-replace publish failed (Win32 "+std::to_string(er)+")");}f->published=true;FileFacts(f->h,Size(Info(f->h)),true);napi_value out;napi_get_boolean(e,true,&out);return out;}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}}
static napi_value ReadFileRel(napi_env e,napi_callback_info i){try{auto a=Args(e,i,3);auto*p=Handle(e,a[0]);if(!p->dir)throw E("EINVAL","parent must be directory");auto n=Wide(Str(e,a[1]));Name(n);double max=0;if(napi_get_value_double(e,a[2],&max)!=napi_ok||max<0||max>409600||max!=(uint32_t)max)throw E("EINVAL","maxBytes must be bounded");HANDLE h=Relative(p->h,n,0x00100081,FILE_SHARE_READ,WS_FILE_OPEN,WS_FILE_NON_DIRECTORY_FILE|WS_FILE_OPEN_REPARSE_POINT|WS_FILE_SYNCHRONOUS_IO_NONALERT,0);try{auto before=Info(h);if(IsDir(before)||IsRp(before)||before.nNumberOfLinks!=1)throw E("ERR_UNSAFE_ENTRY","unsafe file");uint64_t sz=Size(before);if(sz>(uint64_t)max)throw E("ERR_SIZE_LIMIT","file exceeds read limit");std::vector<unsigned char>b((size_t)sz);DWORD got=0;if(sz&&(!ReadFile(h,b.data(),(DWORD)sz,&got,nullptr)||got!=sz))throw E(Code(GetLastError()),"ReadFile failed/short");auto after=Info(h);if(after.dwVolumeSerialNumber!=before.dwVolumeSerialNumber||Index(after)!=Index(before)||Size(after)!=sz||after.nNumberOfLinks!=1||IsRp(after))throw E("ERR_UNSAFE_ENTRY","file changed during read");napi_value out;void*copy=nullptr;if(napi_create_buffer_copy(e,b.size(),b.data(),&copy,&out)!=napi_ok)throw E("ERR_NAPI","buffer allocation failed");CloseHandle(h);return out;}catch(...){CloseHandle(h);throw;}}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}}
static napi_value GetInfo(napi_env e,napi_callback_info i){try{auto a=Args(e,i,1);auto*h=Handle(e,a[0]);auto x=Info(h->h);int64_t ns=((int64_t)Ft(x.ftCreationTime)-116444736000000000LL)*100LL;napi_value o,v;napi_create_object(e,&o);napi_get_boolean(e,IsDir(x),&v);napi_set_named_property(e,o,"isDirectory",v);napi_get_boolean(e,IsRp(x),&v);napi_set_named_property(e,o,"isReparsePoint",v);napi_create_uint32(e,x.nNumberOfLinks,&v);napi_set_named_property(e,o,"links",v);auto put=[&](const char*k,const std::string&s){napi_value z;napi_create_string_utf8(e,s.c_str(),s.size(),&z);napi_set_named_property(e,o,k,z);};put("size",U(Size(x)));put("volumeSerial",U(x.dwVolumeSerialNumber));put("fileIndex",U(Index(x)));put("birthtimeNs",std::to_string(ns));return o;}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}}
static napi_value Discard(napi_env e,napi_callback_info i){try{auto a=Args(e,i,1);auto*h=Handle(e,a[0]);if(h->dir||h->attempted||h->published||h->discarded)throw E("ERR_TRANSACTION_STATE","only a never-published stage may be discarded");auto x=Info(h->h);FileFacts(h->h,Size(x),true);FILE_DISPOSITION_INFO di{};di.DeleteFile=TRUE;if(!SetFileInformationByHandle(h->h,FileDispositionInfo,&di,sizeof(di)))throw E(Code(GetLastError()),"discard by handle failed");h->discarded=true;napi_value v;napi_get_boolean(e,true,&v);return v;}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}}
static napi_value Close(napi_env e,napi_callback_info i){try{auto a=Args(e,i,1);napi_valuetype t;if(napi_typeof(e,a[0],&t)!=napi_ok||t!=napi_external)throw E("EINVAL","native handle required");H*h=nullptr;napi_get_value_external(e,a[0],(void**)&h);if(!h)throw E("EINVAL","invalid handle");if(!h->closed&&h->h!=INVALID_HANDLE_VALUE){if(h->pin.use_count()==1){if(!CloseHandle(h->h))throw E(Code(GetLastError()),"CloseHandle failed");h->pin->h=INVALID_HANDLE_VALUE;}h->closed=true;h->h=INVALID_HANDLE_VALUE;h->pin.reset();}napi_value v;napi_get_boolean(e,true,&v);return v;}catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}}
// Enumerate only the supplied pinned directory, with bounded memory and entries.
static napi_value ListNames(napi_env e,napi_callback_info i){
  try{
    auto a=Args(e,i,1);auto*p=Handle(e,a[0]);if(!p->dir)throw E("EINVAL","directory required");
    DirFacts(p->h);
    std::vector<uint64_t> buf(8192);
    napi_value out;if(napi_create_array(e,&out)!=napi_ok)throw E("ERR_NAPI","array allocation failed");
    uint32_t count=0;bool first=true;
    for(unsigned batch=0;batch<1024;batch++){
      auto cls=first?FileIdBothDirectoryRestartInfo:FileIdBothDirectoryInfo;first=false;
      if(!GetFileInformationByHandleEx(p->h,cls,buf.data(),static_cast<DWORD>(buf.size()*sizeof(uint64_t)))){
        DWORD er=GetLastError();if(er==ERROR_NO_MORE_FILES){DirFacts(p->h);return out;}
        throw E(Code(er),"directory enumeration failed");
      }
      auto* base=reinterpret_cast<unsigned char*>(buf.data());size_t cap=buf.size()*sizeof(uint64_t),offset=0;
      while(true){
        if(offset>cap||cap-offset<offsetof(FILE_ID_BOTH_DIR_INFO,FileName))throw E("ERR_STORAGE_IO","invalid directory record");
        auto* row=reinterpret_cast<FILE_ID_BOTH_DIR_INFO*>(base+offset);
        const size_t header=offsetof(FILE_ID_BOTH_DIR_INFO,FileName);
        const size_t len=row->FileNameLength;
        if(!len||len%sizeof(wchar_t)||len>cap-offset-header||len>512)throw E("ERR_STORAGE_IO","invalid directory name");
        std::wstring name(row->FileName,len/sizeof(wchar_t));
        if(name!=L"."&&name!=L".."){
          if(count>=256)throw E("ERR_SIZE_LIMIT","directory entry limit");
          napi_value value;
          if(napi_create_string_utf16(e,reinterpret_cast<const char16_t*>(name.data()),name.size(),&value)!=napi_ok||
             napi_set_element(e,out,count++,value)!=napi_ok)throw E("ERR_NAPI","directory entry allocation failed");
        }
        if(!row->NextEntryOffset)break;
        if(row->NextEntryOffset<header+len||row->NextEntryOffset>cap-offset||row->NextEntryOffset%alignof(FILE_ID_BOTH_DIR_INFO))throw E("ERR_STORAGE_IO","invalid directory record offset");
        offset+=row->NextEntryOffset;
      }
    }
    throw E("ERR_SIZE_LIMIT","directory enumeration limit");
  }catch(const E&x){Throw(e,x.code.c_str(),x.what());return nullptr;}catch(...){Throw(e,"ERR_NATIVE","unexpected native error");return nullptr;}
}
napi_value ValidateAiImage(napi_env,napi_callback_info);
static napi_value Init(napi_env e,napi_value exports){napi_property_descriptor p[]={{"validateImage",0,ValidateAiImage,0,0,0,napi_default,0},{"openDirectory",0,OpenDir,0,0,0,napi_default,0},{"openChildDirectory",0,OpenChild,0,0,0,napi_default,0},{"createDirectory",0,CreateDirRel,0,0,0,napi_default,0},{"createFile",0,CreateFileRel,0,0,0,napi_default,0},{"publishNoReplace",0,Publish,0,0,0,napi_default,0},{"readFile",0,ReadFileRel,0,0,0,napi_default,0},{"getInfo",0,GetInfo,0,0,0,napi_default,0},{"listNames",0,ListNames,0,0,0,napi_default,0},{"discardStagedFile",0,Discard,0,0,0,napi_default,0},{"close",0,Close,0,0,0,napi_default,0}};napi_define_properties(e,exports,sizeof(p)/sizeof(p[0]),p);return exports;}
NAPI_MODULE(NODE_GYP_MODULE_NAME,Init)
