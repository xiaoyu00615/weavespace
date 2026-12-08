#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <node_api.h>
#include <windows.h>
#include <wincred.h>
#include <string>
#include <vector>
#include <stdexcept>
#pragma comment(lib,"Advapi32.lib")
namespace {
struct Error:std::runtime_error { const char* code; Error(const char*c):std::runtime_error(c),code(c){} };
static void Throw(napi_env e,const char*c){napi_throw_error(e,c,c);}
static std::vector<napi_value> Args(napi_env e,napi_callback_info i,size_t n){
 std::vector<napi_value>a(n+1);size_t count=a.size();
 if(napi_get_cb_info(e,i,&count,a.data(),nullptr,nullptr)!=napi_ok||count!=n)throw Error("EINVAL");
 return a;
}
static std::string String(napi_env e,napi_value v,size_t max){
 size_t n=0;if(napi_get_value_string_utf8(e,v,nullptr,0,&n)!=napi_ok||n==0||n>max)throw Error("EINVAL");
 std::string s(n+1,'\0');if(napi_get_value_string_utf8(e,v,s.data(),s.size(),&n)!=napi_ok)throw Error("EINVAL");s.resize(n);return s;
}
static std::wstring Target(napi_env e,napi_value v){
 auto id=String(e,v,64);if(id.size()!=64)throw Error("EINVAL");
 for(char c:id)if(!((c>='0'&&c<='9')||(c>='a'&&c<='f')))throw Error("EINVAL");
 return L"WeaveSpace/AI/v1/"+std::wstring(id.begin(),id.end());
}
static bool Valid(const unsigned char*p,size_t n){
 if(!p||n==0||n>CRED_MAX_CREDENTIAL_BLOB_SIZE)return false;
 for(size_t i=0;i<n;i++)if(p[i]<33||p[i]>126)return false;
 return true;
}
static napi_value Bool(napi_env e,bool b){napi_value v;napi_get_boolean(e,b,&v);return v;}
static napi_value Null(napi_env e){napi_value v;napi_get_null(e,&v);return v;}
static napi_value Read(napi_env e,napi_callback_info i){
 try{
  auto a=Args(e,i,1);auto t=Target(e,a[0]);PCREDENTIALW c=nullptr;
  if(!CredReadW(t.c_str(),CRED_TYPE_GENERIC,0,&c)){
   if(GetLastError()==ERROR_NOT_FOUND)return Null(e);throw Error("ERR_VAULT");
  }
  napi_value v=nullptr;bool valid=Valid(c->CredentialBlob,c->CredentialBlobSize);
  napi_status s=napi_generic_failure;
  if(valid)s=napi_create_string_utf8(e,reinterpret_cast<char*>(c->CredentialBlob),c->CredentialBlobSize,&v);
  if(c->CredentialBlob)SecureZeroMemory(c->CredentialBlob,c->CredentialBlobSize);
  CredFree(c);
  if(!valid||s!=napi_ok)throw Error("ERR_VAULT");return v;
 }catch(const Error&x){Throw(e,x.code);}catch(...){Throw(e,"ERR_VAULT");}return nullptr;
}
struct Secret{std::string s;~Secret(){if(!s.empty())SecureZeroMemory(s.data(),s.size());}};
static napi_value Write(napi_env e,napi_callback_info i){
 try{
  auto a=Args(e,i,2);auto t=Target(e,a[0]);Secret secret{String(e,a[1],CRED_MAX_CREDENTIAL_BLOB_SIZE)};
  if(!Valid(reinterpret_cast<const unsigned char*>(secret.s.data()),secret.s.size()))throw Error("EINVAL");
  CREDENTIALW c{};c.Type=CRED_TYPE_GENERIC;c.TargetName=t.data();
  c.CredentialBlobSize=static_cast<DWORD>(secret.s.size());c.CredentialBlob=reinterpret_cast<LPBYTE>(secret.s.data());
  c.Persist=CRED_PERSIST_LOCAL_MACHINE;
  if(!CredWriteW(&c,0))throw Error("ERR_VAULT");return Bool(e,true);
 }catch(const Error&x){Throw(e,x.code);}catch(...){Throw(e,"ERR_VAULT");}return nullptr;
}
static napi_value Remove(napi_env e,napi_callback_info i){
 try{auto a=Args(e,i,1);auto t=Target(e,a[0]);
  if(!CredDeleteW(t.c_str(),CRED_TYPE_GENERIC,0)&&GetLastError()!=ERROR_NOT_FOUND)throw Error("ERR_VAULT");
  return Bool(e,true);
 }catch(const Error&x){Throw(e,x.code);}catch(...){Throw(e,"ERR_VAULT");}return nullptr;
}
static napi_value Init(napi_env e,napi_value exports){
 napi_property_descriptor p[]={{"read",0,Read,0,0,0,napi_default,0},{"write",0,Write,0,0,0,napi_default,0},{"remove",0,Remove,0,0,0,napi_default,0}};
 napi_define_properties(e,exports,sizeof(p)/sizeof(p[0]),p);return exports;
}
}
NAPI_MODULE(NODE_GYP_MODULE_NAME,Init)
