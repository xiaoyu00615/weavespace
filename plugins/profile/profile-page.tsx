import { useId, useState } from 'react';
import type { LocalProfileStore } from '../../packages/contracts/types.ts';
import './profile-page.css';
export const USER_PATH='M8 2.5 A3 3 0 1 1 8 8.5 A3 3 0 1 1 8 2.5 M2.5 14 C2.5 11 4.8 10 8 10 C11.2 10 13.5 11 13.5 14';
export function ProfilePage({store}:{store:LocalProfileStore}){
 const [saved,setSaved]=useState(()=>store.read());
 const [name,setName]=useState(saved.displayName),[bio,setBio]=useState(saved.bio);
 const [feedback,setFeedback]=useState<'idle'|'saved'|'error'>('idle');
 const nameId=useId(),bioId=useId();
 const valid=Array.from(name.trim()).length<=64&&Array.from(bio.trim()).length<=180;
 return <section className="ws-profile" aria-label="本机个人资料">
  <div className="ws-profile__identity"><svg viewBox="0 0 16 16" width="60" height="60" aria-hidden="true"><path d={USER_PATH} fill="none" stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"/></svg><div><h2>{saved.displayName||'你'}</h2><p>本机个人资料</p></div></div>
  <div className="ws-profile__layout"><form onSubmit={event=>{event.preventDefault();if(!valid||!store.save({displayName:name,bio})){setFeedback('error');return;}const next=store.read();setSaved(next);setName(next.displayName);setBio(next.bio);setFeedback('saved');}}>
   <label htmlFor={nameId}>显示名称</label>
   <input id={nameId} data-profile-name value={name} onChange={event=>{setName(event.target.value);setFeedback('idle');}} placeholder="你" autoComplete="off"/>
   <p>用于支持个人资料的插件。留空时显示“你”。{Array.from(name.trim()).length}/64</p>
   <label htmlFor={bioId}>个人简介（可选）</label>
   <textarea id={bioId} data-profile-bio value={bio} onChange={event=>{setBio(event.target.value);setFeedback('idle');}} rows={4}/>
   <p>{Array.from(bio.trim()).length}/180</p>
   <div className="ws-profile__actions"><button data-profile-save type="submit" disabled={!valid}>保存资料</button><span role="status" data-profile-feedback={feedback}>{feedback==='saved'?'已保存':feedback==='error'?'无法保存资料，请检查输入或本机存储。':''}</span></div>
  </form>
  <aside className="ws-profile__context"><section><h3>资料预览</h3><strong>{name.trim()||'你'}</strong><p>{bio.trim()||'尚未填写简介'}</p><small>草稿预览 · 保存后对支持个人资料的插件生效</small></section><section><h3>本机身份与隐私</h3><dl><div><dt>账号类型</dt><dd>本机个人资料</dd></div><div><dt>登录状态</dt><dd>无需登录</dd></div><div><dt>存储范围</dt><dd>当前浏览器工作台</dd></div><div><dt>插件停用</dt><dd>保留资料</dd></div></dl><p>这不是系统权限或云账号，不会自动授权 AI 访问项目。</p></section></aside></div>
  <p className="ws-profile__note">资料保存在当前浏览器的本机工作台中，无需登录；不是系统权限或云账号。停用插件不会删除资料。</p>
 </section>;
}
