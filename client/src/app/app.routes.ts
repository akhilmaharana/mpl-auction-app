import { Routes } from '@angular/router';
import { adminGuard, memberGuard, organiserGuard } from './core/auth';

export const routes: Routes = [
  { path: '', title: 'MPL Auction', loadComponent: () => import('./pages/home/home').then((m) => m.Home) },
  { path: 'register', title: 'Register | MPL Auction', loadComponent: () => import('./pages/register/register').then((m) => m.Register) },
  { path: 'login', title: 'Sign in | MPL Auction', loadComponent: () => import('./pages/login/login').then((m) => m.Login) },
  { path: 'account', title: 'My account | MPL Auction', canActivate: [memberGuard], loadComponent: () => import('./pages/member-dashboard/member-dashboard').then((m) => m.MemberDashboard) },
  { path: 'success/:id', title: 'Registered | MPL Auction', loadComponent: () => import('./pages/success/success').then((m) => m.Success) },
  { path: 'admin/login', title: 'Admin login | MPL Auction', loadComponent: () => import('./pages/admin-login/admin-login').then((m) => m.AdminLogin) },
  { path: 'admin', title: 'Admin | MPL Auction', canActivate: [adminGuard], loadComponent: () => import('./pages/admin-dashboard/admin-dashboard').then((m) => m.AdminDashboard) },
  { path: 'organiser', title: 'Organiser | MPL Auction', canActivate: [organiserGuard], loadComponent: () => import('./pages/admin-dashboard/admin-dashboard').then((m) => m.AdminDashboard) },
  { path: '**', redirectTo: '' },
];
