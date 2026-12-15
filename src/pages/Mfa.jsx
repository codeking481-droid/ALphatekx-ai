import React from "react";
import { Navigate } from "react-router-dom";

export default function Mfa() { return <Navigate to="/login" replace />; }
