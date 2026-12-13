// Bounded Windows image decoding, independent of filesystem authority.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <wincodec.h>
#include <wrl/client.h>
#include <node_api.h>
#include <cstdint>
#include <vector>
#include <cstring>
using Microsoft::WRL::ComPtr;
namespace {
constexpr size_t MaxBytes=5u*1024u*1024u;
constexpr UINT MaxEdge=8192;
constexpr uint64_t MaxPixels=16u*1024u*1024u;
const GUID WebpContainer={0xe094b0e2,0x67f2,0x45b3,{0xb0,0xea,0x11,0x53,0x37,0xca,0x7c,0xf3}};
const CLSID WebpDecoder={0x7693e886,0x51c9,0x4070,{0x84,0x19,0x9f,0x70,0x73,0x8e,0xc8,0xfa}};
struct ComScope {
 HRESULT hr=CoInitializeEx(nullptr,COINIT_MULTITHREADED);
 ~ComScope(){if(SUCCEEDED(hr))CoUninitialize();}
 bool ok()const{return SUCCEEDED(hr)||hr==RPC_E_CHANGED_MODE;}
};
napi_value result(napi_env env,const char* status,UINT w=0,UINT h=0){
 napi_value o,v;if(napi_create_object(env,&o)!=napi_ok)return nullptr;
 napi_create_string_utf8(env,status,NAPI_AUTO_LENGTH,&v);napi_set_named_property(env,o,"status",v);
 if(w&&h){napi_create_uint32(env,w,&v);napi_set_named_property(env,o,"width",v);napi_create_uint32(env,h,&v);napi_set_named_property(env,o,"height",v);}
 return o;
}
// Native-only diagnostic; fixed stage and HRESULT, never source bytes or paths.
// Host's admission layer consumes status only.
napi_value failure(napi_env env,const char* status,const char* stage,HRESULT hr){
 napi_value o=result(env,status),v;
 if(!o)return nullptr;
 napi_create_string_utf8(env,stage,NAPI_AUTO_LENGTH,&v);napi_set_named_property(env,o,"stage",v);
 napi_create_uint32(env,static_cast<uint32_t>(hr),&v);napi_set_named_property(env,o,"hresult",v);
 return o;
}
}
napi_value ValidateAiImage(napi_env env,napi_callback_info info){
 try{
  size_t argc=2;napi_value args[2];bool buffer=false;void* raw=nullptr;size_t size=0,len=0;char mime[32]={};
  if(napi_get_cb_info(env,info,&argc,args,nullptr,nullptr)!=napi_ok||argc!=2||
    napi_get_value_string_utf8(env,args[0],mime,sizeof(mime),&len)!=napi_ok||len>=sizeof(mime)-1||strlen(mime)!=len||
    napi_is_buffer(env,args[1],&buffer)!=napi_ok||!buffer||
    napi_get_buffer_info(env,args[1],&raw,&size)!=napi_ok||!raw||!size||size>MaxBytes)return result(env,"invalid");
  const auto* b=static_cast<const BYTE*>(raw);
  const GUID* format=nullptr;const CLSID* cls=nullptr;
  const BYTE png[]={137,80,78,71,13,10,26,10};
  if(!strcmp(mime,"image/png")&&size>=24&&!memcmp(b,png,8)&&!memcmp(b+12,"IHDR",4)){format=&GUID_ContainerFormatPng;cls=&CLSID_WICPngDecoder;}
  else if(!strcmp(mime,"image/jpeg")&&size>=4&&b[0]==255&&b[1]==216&&b[2]==255){format=&GUID_ContainerFormatJpeg;cls=&CLSID_WICJpegDecoder;}
  else if(!strcmp(mime,"image/webp")&&size>=12&&!memcmp(b,"RIFF",4)&&!memcmp(b+8,"WEBP",4)){format=&WebpContainer;cls=&WebpDecoder;}
  else return result(env,"invalid");
  ComScope com;if(!com.ok())return failure(env,"unavailable","com-initialize",com.hr);
  std::vector<BYTE> copy(b,b+size);
  ComPtr<IWICImagingFactory> factory;
  HRESULT hr=CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(factory.GetAddressOf()));
  if(FAILED(hr))return failure(env,"unavailable","factory-create",hr);
  ComPtr<IWICStream> stream;
  hr=factory->CreateStream(stream.GetAddressOf());
  if(FAILED(hr))return failure(env,"unavailable","stream-create",hr);
  hr=stream->InitializeFromMemory(copy.data(),static_cast<DWORD>(size));
  if(FAILED(hr))return failure(env,"unavailable","stream-initialize",hr);
  ComPtr<IWICBitmapDecoder> decoder;
  hr=CoCreateInstance(*cls,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(decoder.GetAddressOf()));
  if(FAILED(hr))return failure(env,"unavailable","decoder-create",hr);
  hr=decoder->Initialize(stream.Get(),WICDecodeMetadataCacheOnDemand);
  if(FAILED(hr))return failure(env,"invalid","decoder-initialize",hr);
  GUID actual{};UINT frames=0,w=0,h=0;
  hr=decoder->GetContainerFormat(&actual);
  if(FAILED(hr)||!IsEqualGUID(actual,*format))return failure(env,"invalid","container-format",FAILED(hr)?hr:E_FAIL);
  hr=decoder->GetFrameCount(&frames);
  if(FAILED(hr)||frames!=1)return failure(env,"invalid","frame-count",FAILED(hr)?hr:E_FAIL);
  ComPtr<IWICBitmapFrameDecode> frame;
  hr=decoder->GetFrame(0,frame.GetAddressOf());
  if(FAILED(hr))return failure(env,"invalid","frame-open",hr);
  hr=frame->GetSize(&w,&h);
  if(FAILED(hr)||!w||!h)return failure(env,"invalid","frame-size",FAILED(hr)?hr:E_FAIL);
  if(w>MaxEdge||h>MaxEdge||uint64_t(w)*h>MaxPixels)return result(env,"limit");
  ComPtr<IWICFormatConverter> converter;
  hr=factory->CreateFormatConverter(converter.GetAddressOf());
  if(FAILED(hr))return failure(env,"unavailable","converter-create",hr);
  hr=converter->Initialize(frame.Get(),GUID_WICPixelFormat32bppBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom);
  if(FAILED(hr))return failure(env,"invalid","pixel-converter",hr);
  // Decode every pixel, not just metadata; output allocation bounded to 64 MiB.
  const UINT stride=w*4,bytes=stride*h;
  std::vector<BYTE> pixels(bytes);
  hr=converter->CopyPixels(nullptr,stride,bytes,pixels.data());
  if(FAILED(hr))return failure(env,"invalid","copy-pixels",hr);
  return result(env,"ready",w,h);
 }catch(...){return result(env,"unavailable");}
}
