import React from "react";
import { Navigate } from "react-router-dom";

export default function VerifyEmail() { return <Navigate to="/login?verify=google" replace />; }
